import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applicationGraph, groupBindings, nativeGroup } from '../compiler.mjs'
import { inspectFunctions } from './pure-functions.mjs'
import { createTree, connectTree, buildTree, openNativeGroups, nativeWorkerProgram } from '../dist/index.js'

test('a native group never silently treats marked code as an unrestricted host module', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-directives-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'rules.ts')
  const build = () => nativeGroup('physics', { rules: file })
  for (const text of [
    "export const score = () => { 'use stream'; return Date.now() }",
    "export function score() { 'use strict'; 'use stream'; return Math.random() }",
    "export function score() { function bonus() { 'use stream'; return Date.now() } return bonus() }",
    "export class Rules { score() { 'use stream'; return Date.now() } }",
  ]) {
    assert.throws(() => inspectFunctions(file, text), /pure function/)
    await writeFile(file, text)
    await assert.rejects(build(), /pure function/)
  }
  await writeFile(file, "'use stream'; export const graph = Date.now()")
  await assert.rejects(build(), /graph compiler/)

  await writeFile(file, "// 'use stream' is documentation here\nexport const clock = () => Date.now()")
  await build()
  await writeFile(file, "export function score(n: number) { 'use strict'; 'use stream'; return n }")
  const { spec } = await build()
  const bytes = spec.variants[0].assets[0].bytes
  const { rules } = await import('data:text/javascript;base64,' + Buffer.from(bytes).toString('base64'))
  assert.equal(rules.score(3), 3)
  assert.throws(() => rules.score('3'), TypeError)
})

test('self-contained native groups cannot bundle a second Koota runtime', async (t) => {
  // Resolve the installed Koota peer as a real application would.
  const root = await mkdtemp(join(import.meta.dirname, '../dist/stream-koota-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'rules.ts')
  const host = join(root, 'host.ts')
  await writeFile(host, "export * from './rules.ts'")
  const build = () => nativeGroup('physics', { rules: host })
  const runtime = fileURLToPath(import.meta.resolve('koota'))
  for (const code of [
    "import { trait } from 'koota'; export const Pilot = trait()",
    "export { createWorld } from 'koota/isolated'",
    'export { trait } from ' + JSON.stringify(relative(root, runtime)),
    'export { trait } from ' + JSON.stringify(runtime),
  ]) {
    await writeFile(file, code)
    await assert.rejects(build(), /Koota.*host/)
  }
  await writeFile(
    file,
    "import type { Trait } from 'koota'; export function same(a: Trait,b: Trait){return a === b}",
  )
  await build()
  await writeFile(
    file,
    'import type { Trait } from ' +
      JSON.stringify(relative(root, runtime)) +
      '; export type Bindings = Record<string, Trait>; export const ok = true',
  )
  await build()
})

test('compiled native functions reject non-scalars before coercion and capture Math on import', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-scalar-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'score.stream.ts')
  for (const param of ['x', 'x: object', 'x: any', 'x?: number', 'this: number']) {
    const text = 'export function score(' + param + "){'use stream'; return +x}"
    assert.throws(() => inspectFunctions(file, text), /parameter|identifier/)
  }
  await writeFile(
    file,
    `
    const clamp = (n: number) => Math.max(0, n)
    export function score(x: number, round: boolean) {
      'use stream'
      return round ? Math.round(clamp(+x)) : +x
    }
  `,
  )
  const build = await nativeGroup('physics', { scoring: file })
  const bytes = build.spec.variants[0].assets[0].bytes
  const { scoring } = await import('data:text/javascript;base64,' + Buffer.from(bytes).toString('base64'))
  let calls = 0
  const stateful = { valueOf: () => ++calls }
  for (const input of [stateful, stateful, '1', true, null, undefined, Symbol(), 1n])
    assert.throws(() => scoring.score(input, true), TypeError)
  assert.throws(() => scoring.score(2, stateful), TypeError)
  assert.equal(calls, 0)
  const original = Math.round
  try {
    Math.round = () => -99
    assert.equal(scoring.score(2.7, true), 3)
    assert.equal(scoring.score(-1.2, true), 0)
  } finally {
    Math.round = original
  }
  const wrapper = join(root, 'wrapper.ts')
  await writeFile(wrapper, "export {score} from './score.stream.ts'")
  await writeFile(file, "export function score(x: number){'use stream'; return Math.random()}")
  await assert.rejects(nativeGroup('physics', { scoring: wrapper }), /pure function/)
})

test('page startup requests exactly the static closure including cyclic imports', async (t) => {
  const files = [
    ['index.html', ['app.js']],
    ['app.js', ['math.js'], ['shop.js']],
    ['math.js', ['types.js']],
    ['types.js', ['math.js', 'icons.svg']],
    ['icons.svg'],
    ['shop.js', ['types.js', 'shop.css']],
    ['shop.css'],
  ].map(([path, imports, lazy]) => ({ path, imports, lazy, bytes: Buffer.from(path) }))
  const tree = createTree()
  const { objects } = buildTree(tree, applicationGraph(files))
  const reads = []
  const connection = await connectTree(tree, {
    operations: { 'web.v1': ({ data }) => data.path },
    async read(key) {
      const body = objects.get(key)
      reads.push(new TextDecoder().decode(body))
      return body
    },
  })
  t.after(async () => {
    await connection.dispose()
    tree.dispose()
  })
  assert.ok(await connection.prepare(['shell']))
  assert.ok(connection.commit())
  assert.deepEqual(reads.sort(), ['app.js', 'icons.svg', 'index.html', 'math.js', 'types.js'])
  assert.ok(await connection.prepare(['shell', 'web.shop.js']))
  assert.ok(connection.commit())
  assert.deepEqual(reads.slice(5).sort(), ['shop.css', 'shop.js'])
  assert.throws(() => applicationGraph(files.filter((f) => f.path !== 'shop.js')), /Missing lazy/)
  assert.throws(() => applicationGraph(files.filter((f) => f.path !== 'icons.svg')), /Missing application/)
  assert.throws(() => applicationGraph([...files, files[0]]), /duplicate/)
})
test('compiler checks function-level directives before compiling trusted groups', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-systems-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'steer.stream.ts')
  const code = (expr) =>
    "export function transition(grip:number,ice:boolean){'use stream';const next=" +
    expr +
    ';return {speed:next}}'
  for (const bad of [
    'Date.now()',
    'Math.random()',
    'Math[grip]()',
    '++grip',
    'transition(grip,ice)',
    'globalThis.x',
    '({get speed(){return 1}}).speed',
    'new Date()',
  ]) {
    assert.throws(() => inspectFunctions(file, code(bad)), /pure function/)
  }
  await writeFile(file, code('ice ? Math.min(grip,0.2) : grip'))
  const build = await nativeGroup('physics', { steering: file })
  const plugin = await groupBindings([build], 'game.ts')
  assert.match(plugin.load(file), /transition.*modules.steering/)
  const tree = createTree()
  t.after(() => tree.dispose())
  buildTree(tree, [build.spec])
  await assert.rejects(
    openNativeGroups(tree, [build.pin], { read: async () => new Uint8Array(build.pin.size) }),
    /unavailable/,
  )
  const expected = build.spec.variants[0].assets[0].bytes
  const backing = new Uint8Array(expected.length + 12)
  const view = backing.subarray(5, 5 + expected.length)
  view.set(expected)
  const worker = await nativeWorkerProgram(tree, build.pin, { read: async () => view })
  backing.fill(0)
  assert.deepEqual(new Uint8Array(worker), new Uint8Array(expected))
  const moved = structuredClone(worker, { transfer: [worker] })
  assert.equal(worker.byteLength, 0)
  assert.equal(moved.byteLength, expected.length)
  await writeFile(file, code('grip'))
  const other = await nativeGroup('physics', { steering: file })
  assert.notEqual(other.pin.hash, build.pin.hash)
  buildTree(tree, [other.spec])
  let fetches = 0
  const reports = []
  await assert.rejects(
    openNativeGroups(tree, [build.pin], {
      onFailure: (e) => reports.push(e),
      async read() {
        fetches++
      },
    }),
    /original release/,
  )
  assert.equal(fetches, 0)
  assert.ok(
    reports.some((e) => e.stage === 'verify' && e.feature === 'physics' && e.asset === build.pin.hash),
  )
  await writeFile(file, code('Math.random()'))
  await assert.rejects(nativeGroup('physics', { steering: file }), /pure function/)
})
