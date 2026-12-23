import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { openApplication, createModuleDemand } from '@automata-pinata/stream'
import { bindImports } from '@automata-pinata/stream/compiler'

const html = new TextEncoder().encode('shell')
function file(bytes = html) {
  return {
    hash: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
    imports: [],
    lazy: [],
    peers: [],
  }
}
function projection() {
  return {
    schema: 1,
    state: 'a'.repeat(64),
    files: {
      'index.html': { ...file(), imports: ['assets/main.js'] },
      'assets/main.js': { ...file(), lazy: ['assets/menu.js'], peers: ['assets/main.js'] },
      'assets/menu.js': file(),
    },
  }
}

test('the application gate pins metadata and verifies the requested bytes on demand', async () => {
  const input = projection()
  const gate = openApplication(input)
  assert.equal(gate.state, input.state)
  const entry = gate.file('index.html')
  input.files['index.html'] = file(new Uint8Array())
  assert.throws(() => entry.imports.push('unlisted.js'), TypeError)
  assert.throws(() => {
    entry.size = 0
  }, TypeError)
  assert.equal(await gate.verify('index.html', html.buffer), entry)
  assert.equal(gate.file('toString'), undefined)
  await assert.rejects(gate.verify('unlisted.js', html.buffer), /Missing or incomplete/)
  await assert.rejects(gate.verify('index.html', html.slice(1).buffer), /Missing or incomplete/)
  await assert.rejects(gate.verify('index.html', html.slice().reverse().buffer), /digest mismatch/)
})

test('the application gate rejects bad projections and unresolved static, lazy or cyclic edges', () => {
  for (const patch of [{ schema: 2 }, { state: 'bad' }, { files: {} }])
    assert.throws(() => openApplication({ ...projection(), ...patch }), /Invalid application projection/)
  for (const name of ['../file', '/file', 'assets/.hidden', 'assets//nested', 'assets/a?b']) {
    const input = projection()
    input.files[name] = file()
    assert.throws(() => openApplication(input), /Invalid application object/)
  }
  for (const patch of [{ size: -1 }, { size: 0.5 }, { hash: 'invalid' }]) {
    const input = projection()
    Object.assign(input.files['index.html'], patch)
    assert.throws(() => openApplication(input), /Invalid application object/)
  }
  for (const key of ['imports', 'lazy', 'peers']) {
    const input = projection()
    input.files['assets/main.js'][key] = ['missing.js']
    assert.throws(() => openApplication(input), /Missing application dependency/)
  }
})

test('bindings leave type imports and strings alone and wrap every literal async import', async () => {
  const preamble = "type Shape = import('./types').Shape; const text = \"import('🚀')\";"
  assert.equal(await bindImports(preamble, 'page.ts', './runtime', assert.fail), undefined)
  const source = preamble + " async function run(){ await import('./menu'); return import('./race') }"
  const output = await bindImports(source, 'page.ts', './runtime', (name) => 'page.' + name.slice(2))
  assert.equal(
    output,
    'import { demand as __streamDemand } from "./runtime"\n' +
      preamble +
      ' async function run(){ await __streamDemand("page.menu",()=>import(\'./menu\')); return __streamDemand("page.race",()=>import(\'./race\')) }',
  )
})

test('bindings refuse invalid syntax, computed loads, import options, collisions and invalid ids', async () => {
  for (const [source, reason] of [
    ['const =', /Invalid source/],
    ['import(path)', /static module boundary/],
    ['import("./data", { with: { type: "json" } })', /static module boundary/],
    ['const __streamDemand = 1; import("./menu")', /Reserved identifier/],
    ['import("./menu")', /Invalid module id/],
  ])
    await assert.rejects(
      bindImports(source, 'page.ts', './runtime', () => '../menu'),
      reason,
    )
})

test('module demand shares pending loads even for reentrant observers and releases the settled job', async () => {
  const states = []
  let nested
  const demand = createModuleDemand({
    observe(feature, state) {
      states.push([feature, state])
      if (feature === 'page.menu' && state === 'loading') nested = demand(feature, assert.fail)
    },
  })
  const wait = Promise.withResolvers()
  const first = demand('page.menu', () => wait.promise)
  assert.equal(nested, first)
  assert.equal(demand('page.menu', assert.fail), first)
  assert.equal(await demand('page.race', async () => 'race'), 'race')
  wait.resolve('menu')
  assert.equal(await first, 'menu')
  assert.equal(await demand('page.menu', async () => 'next'), 'next')
  assert.deepEqual(states, [
    ['page.menu', 'loading'],
    ['page.race', 'loading'],
    ['page.race', 'ready'],
    ['page.menu', 'ready'],
    ['page.menu', 'loading'],
    ['page.menu', 'ready'],
  ])
})

test('synchronous and asynchronous import failures propagate once and permit retry despite broken diagnostics', async () => {
  const reports = []
  const error = Error('private module location')
  const demand = createModuleDemand({
    observe(_feature, state) {
      if (state === 'loading') throw Error('observer failed')
      return Promise.reject(Error('async observer failed'))
    },
    async onFailure(event) {
      reports.push(event)
      throw Error('reporter failed')
    },
  })
  for (const load of [
    () => {
      throw error
    },
    async () => {
      throw error
    },
  ]) {
    const first = demand('page.menu', load)
    assert.equal(demand('page.menu', assert.fail), first)
    await assert.rejects(first, (actual) => actual === error)
    assert.equal(await demand('page.menu', async () => 'recovered'), 'recovered')
  }
  assert.deepEqual(reports, Array(2).fill({ stage: 'activate', code: 'exception', feature: 'page.menu' }))
})
