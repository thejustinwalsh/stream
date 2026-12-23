import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorld } from 'koota/isolated'
import {
  buildTree,
  connectTree,
  createInstances,
  createTraitLibrary,
  createTree,
  defineStream,
  f32,
  trait,
  view,
} from '@automata-pinata/stream'
import { compileSystems } from '@automata-pinata/stream/compiler'

const source = `'use stream'
import { Asset, Requires, System, defineStream, f32, trait } from '@automata-pinata/stream'
const game = defineStream({
  Course: trait(),
  Lamp: trait({ name: '', x: f32(0), lit: false }),
  Echo: trait({ name: '', x: f32(0), lit: false }),
})
type Inputs = {
  dependencies: { Course: { name: string }, Lamp: { name: string, x: number } }
  assets: { site: { origin: [number, number] } }
  frame: { tick: number } | null
}
export default function scene({ site }: { site: Uint8Array }) {
  return [
    game.feature(game.Lamp, Requires(game.Course), Asset({ id: 'site', type: 'json', source: site }),
      System((input: Inputs) => ({
        name: input.dependencies.Course.name,
        x: Math.max(1, input.assets.site.origin[0]) + (input.frame ? input.frame.tick : 0),
        lit: input.assets.site.origin[1] > 0
      }))),
    game.feature(game.Echo, Requires(game.Lamp), System((input: Inputs) => ({
      name: input.dependencies.Lamp.name + ' echo', x: -input.dependencies.Lamp.x, lit: false
    }))),
  ]
}`
const site = new TextEncoder().encode('{"origin":[12,1]}')
const course = { id: 'Course', variants: [{ capability: 'course', data: { name: 'Ice' } }] }
const lamp = { name: 'Ice', x: 12, lit: true }
const echo = { name: 'Ice echo', x: -12, lit: false }
const selection = view({ lamp: 'Lamp', echo: 'Echo' })

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-system-'))
  const file = join(dir, 'scene.stream.ts')
  const tree = createTree()
  const objects = new Map()
  const clients = []
  t.after(async () => {
    for (const client of clients) await client.dispose()
    tree.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  async function compile(text = source, bytes = site) {
    await writeFile(file, text)
    return compileSystems(file, { target: 'module', inputs: { site: bytes } }).specs
  }
  function publish(specs) {
    const build = buildTree(tree, [course, ...specs])
    for (const [id, bytes] of build.objects) objects.set(id, bytes)
  }
  async function client(options = {}) {
    const connection = await connectTree(tree, {
      modules: true,
      operations: { course: ({ data }) => data },
      processors: ['json'],
      assetPool: {
        prepare(type, bytes) {
          assert.equal(type, 'json')
          return JSON.parse(new TextDecoder().decode(bytes))
        },
      },
      async read(hash) {
        return objects.get(hash)
      },
      ...options,
    })
    clients.push(connection)
    return connection
  }
  return { compile, publish, client }
}

test('pure modules share host and dynamic traits across clients and Koota placements survive reload', async (t) => {
  const { compile, publish, client } = await fixture(t)
  const specs = await compile()
  assert.deepEqual(
    specs.map((s) => s.requires),
    [['Course'], ['Lamp']],
  )
  const variant = specs[0].variants[0]
  assert.equal(variant.capability, 'system.esm.v1')
  assert.deepEqual(variant.data.trait, {
    id: 'Lamp',
    schema: { lit: false, name: '', x: { type: 'f32', value: 0 } },
  })
  const code = new TextDecoder().decode(variant.assets.find((a) => a.id === 'code').bytes)
  assert.match(code, /export default input=>/)
  assert.doesNotMatch(code, /import|koota|origin":\[12/)
  publish(specs)

  const host = defineStream({ Lamp: trait({ lit: false, x: f32(0), name: '' }) })
  const library = createTraitLibrary(host.traits)
  const a = await client({ library, traits: host.traits })
  const b = await client({ library, traits: host.traits })
  const world = createWorld()
  const rows = createInstances(world)
  t.after(() => {
    rows.dispose()
    world.destroy()
  })
  assert.ok(await a.prepare(selection))
  assert.equal(a.component('Lamp'), undefined)
  assert.deepEqual(a.placements(), [])
  assert.throws(() => a.run('Lamp', null), /not active/)
  assert.ok(a.commit())
  const Echo = a.component('Echo')
  assert.equal(a.component('Lamp'), host.Lamp)
  assert.notEqual(Echo, host.Lamp)
  assert.deepEqual(a.get(host.Lamp), lamp)
  assert.deepEqual(a.run(host.Lamp, { tick: 5 }), { ...lamp, x: 17 })
  assert.deepEqual(a.get('Echo'), echo)
  assert.deepEqual(a.get(Echo), echo)
  assert.deepEqual(a.run(Echo, null), echo)
  assert.deepEqual(a.peek(selection).live.read(), { lamp, echo })
  rows.replace(a.placements())
  const query = world.query(Echo)
  const original = rows.get('Echo')
  assert.deepEqual(query.toArray(), [original])
  assert.deepEqual(world.get(original, Echo), echo)
  assert.deepEqual(world.get(rows.get('Lamp'), host.Lamp), lamp)

  await b.request(selection)
  assert.equal(b.component('Echo'), Echo)
  assert.equal(b.component('Lamp'), host.Lamp)
  rows.replace(b.placements())
  assert.equal(rows.get('Echo'), original)

  publish(await compile(source.replace('Math.max(1', 'Math.max(20')))
  assert.ok(await a.prepare(selection))
  assert.deepEqual(a.get('Lamp'), lamp)
  assert.ok(a.commit())
  assert.equal(a.get('Lamp').x, 20)
  assert.equal(b.get('Lamp').x, 12)
  assert.equal(a.get('Echo').x, -20)
  assert.equal(a.component('Echo'), Echo)
  rows.replace(a.placements())
  assert.equal(world.has(original), false)
  assert.equal(world.get(rows.get('Echo'), Echo).x, -20)

  publish([])
  assert.ok(await a.prepare([]))
  assert.ok(a.commit())
  assert.equal(a.component('Echo'), undefined)
  rows.replace(a.placements())
  assert.deepEqual(query.toArray(), [])
  publish(await compile())
  assert.ok(await a.prepare(selection))
  assert.ok(a.commit())
  assert.equal(a.component('Echo'), Echo)
  rows.replace(a.placements())
  assert.deepEqual(query.toArray(), [rows.get('Echo')])
})

test('a configured host trait keeps its identity without an explicit library', async (t) => {
  const { compile, publish, client } = await fixture(t)
  publish(await compile())
  const Echo = trait({ x: f32(0), name: '', lit: false })
  const a = await client({ traits: { Echo } })
  const live = await a.request(view({ echo: Echo }))
  assert.equal(a.component('Echo'), Echo)
  assert.equal(a.component(Echo), Echo)
  assert.deepEqual(live.read().echo, echo)
  assert.deepEqual(a.run(Echo, null), echo)
})

const numericSource = `'use stream'
import { System, Requires, defineStream, trait, f16, f32, f64, u8, i32 } from '@automata-pinata/stream'
const game = defineStream({
  Light: trait({ half: f16(0), single: f32(0), double: f64(0), plain: 0, level: u8(0), count: i32(0) }),
  Display: trait({ half: 0, single: 0, level: 0 }),
})
type Record = { half: number, single: number, double: number, plain: number, level: number, count: number }
export default [
  game.feature(game.Light, System((input: { frame: Record | null }) =>
    input.frame ?? { half: 0.1, single: 0.1, double: 0.1, plain: 0.1, level: 255, count: -2147483648 })),
  game.feature(game.Display, Requires(game.Light), System((input: { dependencies: { Light: Record } }) => ({
    half: input.dependencies.Light.half,
    single: input.dependencies.Light.single,
    level: input.dependencies.Light.level,
  }))),
]`

test('the pure compiler checks numeric defaults before Koota can narrow them', async (t) => {
  const { compile } = await fixture(t)
  for (const value of ['u8(300)', 'u8(-1)', 'i32(2147483648)', 'f16(70000)', 'f32(1e39)']) {
    await assert.rejects(compile(numericSource.replace('u8(0)', value)), /out of range/, value)
  }
})

test('system reads, dependencies, frame evaluation and Koota placements agree at storage precision', async (t) => {
  const { compile, publish, client } = await fixture(t)
  publish(await compile(numericSource))
  const a = await client()
  const lights = view({ light: 'Light', display: 'Display' })
  const live = await a.request(lights)
  const input = { half: 0.1, single: 0.1, double: 0.1, plain: 0.1, level: 255, count: -2147483648 }
  const stored = { ...input, half: Math.f16round(0.1), single: Math.fround(0.1) }
  const display = { half: stored.half, single: stored.single, level: stored.level }
  assert.deepEqual(a.get('Light'), stored)
  assert.deepEqual(a.get('Display'), display)
  assert.deepEqual(live.read(), { light: stored, display })
  assert.deepEqual(a.run('Light', input), stored)
  assert.equal(input.single, 0.1)
  assert.ok(Object.isFrozen(a.run('Light', input)))
  const world = createWorld()
  const rows = createInstances(world)
  try {
    rows.replace(a.placements())
    assert.deepEqual(world.get(rows.get('Light'), a.component('Light')), stored)
    assert.deepEqual(world.get(rows.get('Display'), a.component('Display')), display)
  } finally {
    rows.dispose()
    world.destroy()
  }
  for (const patch of [
    { level: -1 },
    { level: 300 },
    { level: 1.5 },
    { count: 2147483648 },
    { count: -2147483649 },
    { half: 65505 },
    { single: 1e39 },
    { double: Infinity },
    { plain: Number.NaN },
  ])
    assert.throws(() => a.run('Light', { ...input, ...patch }), /out of range|JSON/)
  for (const [before, after] of [
    ['level: 255', 'level: 300'],
    ['level: 255', 'level: 1 / 0'],
    ['single: 0.1', 'single: 1e39'],
    ['plain: 0.1', 'plain: 1 / 0'],
  ]) {
    publish(await compile(numericSource.replace(before, after)))
    assert.ok(await a.prepare(lights))
    assert.deepEqual(
      a.staged().blocked.map(({ id }) => id),
      ['Light', 'Display'],
    )
    assert.equal(a.commit(), false)
    assert.deepEqual(a.get('Light'), stored)
  }
})

test('two placements of one dynamic trait need their own IDs for lookup', async (t) => {
  const { compile, publish, client } = await fixture(t)
  const [first, second] = await compile()
  const north = { ...second, id: 'North' }
  const south = { ...second, id: 'South' }
  publish([first, north, south])
  const a = await client()
  assert.ok(await a.prepare(['North', 'South']))
  assert.ok(a.commit())
  const Echo = a.component('North')
  assert.equal(a.component('South'), Echo)
  assert.throws(() => a.get(Echo), /ambiguous/i)
  assert.throws(() => a.run(Echo, null), /ambiguous/i)
  assert.deepEqual(a.get('South'), echo)
  assert.deepEqual(a.run('North', null), echo)
  assert.ok(await a.prepare(['North']))
  assert.ok(a.commit())
  assert.deepEqual(a.get(Echo), echo)
})

test('stale and incompatible proposals cannot replace a running module or rebind a trait', async (t) => {
  const { compile, publish, client } = await fixture(t)
  const good = await compile()
  publish(good)
  const a = await client()
  await a.request(selection)
  const before = a.plan()
  const Lamp = a.component('Lamp')
  publish(await compile(source.replace('Math.max(1', 'Math.max(80')))
  assert.ok(await a.prepare(selection))
  publish(good)
  assert.equal(a.commit(), false)
  assert.equal(a.plan(), before)
  publish(await compile(source.replace('x: f32(0)', 'x: f32(1)')))
  assert.ok(await a.prepare(selection))
  assert.throws(() => a.commit(), /Incompatible Stream trait Lamp/)
  a.discard()
  assert.equal(a.plan(), before)
  assert.equal(a.component('Lamp'), Lamp)
  assert.deepEqual(a.run('Lamp', null), lamp)
  publish(good)
  assert.ok(await a.prepare(selection))
  assert.ok(a.commit())
  assert.equal(a.component('Lamp'), Lamp)
})

test('module loading needs opt-in, canonical bytes, valid JSON and matching output fields', async (t) => {
  const { compile, publish, client } = await fixture(t)
  const good = await compile()
  publish(good)
  const cold = await client({ modules: false })
  await assert.rejects(cold.request(selection), /unavailable/)
  const a = await client()
  await a.request(selection)
  const before = a.plan()
  const altered = structuredClone(good)
  const code = altered[0].variants[0].assets.find((a) => a.id === 'code')
  code.bytes = new TextEncoder().encode(new TextDecoder().decode(code.bytes) + '\nthrow Error("modified")')
  for (const specs of [
    altered,
    await compile(source, new TextEncoder().encode('{')),
    await compile(source, new TextEncoder().encode('{}')),
    await compile(source.replace('input.dependencies.Course.name', '1')),
    await compile(source.replace('name: input.dependencies.Course.name,', '')),
    await compile(source.replace('name: input.dependencies.Course.name,', 'extra: true, name: "ice",')),
  ]) {
    publish(specs)
    assert.ok(await a.prepare(selection))
    assert.equal(
      a.staged().blocked.some((node) => node.id === 'Lamp'),
      true,
    )
    assert.equal(a.commit(), false)
    assert.equal(a.plan(), before)
    assert.deepEqual(a.run('Lamp', null), lamp)
  }
  assert.throws(() => a.run('Lamp', { tick: Infinity }), /JSON/)
})

test('the compiler rejects impure or untyped systems before choosing a branch', async (t) => {
  const { compile } = await fixture(t)
  for (const expression of [
    'Date.now()',
    'Math.random()',
    'input.frame.constructor',
    'input.frame[input.frame.tick]',
    'new Date()',
    'game.Lamp.id',
    'globalThis',
    'site',
    '() => 0',
    'input.frame.tick++',
  ]) {
    await assert.rejects(
      compile(source.replace('input.dependencies.Course.name', 'true ? "Ice" : ' + expression)),
      /stream\/pure-graph/,
      expression,
    )
  }
  await assert.rejects(compile(source.replace('(input: Inputs)', 'input')), /one typed data parameter/)
  await assert.rejects(compile(source.replace("type: 'json'", "type: 'bytes'")), /JSON inputs/)
})
