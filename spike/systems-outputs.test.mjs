import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildTree,
  connectTree,
  createStepBuffer,
  createTree,
  integerSteps,
  openSystems,
} from '@automata-pinata/stream'
import { readGraph } from '../devtools/offline.mjs'
import { compileSystems } from './systems.mjs'

const source = `'use stream'
import { defineStream, Effect, Requires, trait } from '@automata-pinata/stream'
const Ice = trait()
const Race = trait()
const Award = trait()
const Legacy = trait()
const game = defineStream({ Ice, Race, Award, Legacy })
export default [
  game.feature(Award, Requires(Race), Effect({
    output: 'score', order: -1, parameter: 3,
    step: (v: number, tick: number, n: number): number => Math.imul(v, n),
  })),
  game.feature(Race, Requires(Ice), Effect({
    output: 'score', parameter: 7,
    step: (v: number, tick: number, n: number): number => tick === 0 ? (v + n) | 0 : v,
  })),
  game.feature(Ice, Effect({
    output: 'speed', parameter: 2,
    step: (v: number, tick: number, n: number): number => Math.imul(v, n),
  })),
  game.feature(Legacy, Effect({
    parameter: 1, step: (v: number, tick: number, n: number): number => (v - n) | 0,
  })),
]`

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-outputs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'rules.stream.ts')
  await writeFile(file, source)
  return { file, out: join(dir, 'release') }
}

test('published effects isolate score, speed and legacy calculations through the same-origin reader', async (t) => {
  const { file, out } = await fixture(t)
  execFileSync(process.execPath, [
    join(import.meta.dirname, 'cli.mjs'),
    'systems',
    file,
    '--target',
    'wasm',
    '--out',
    out,
  ])
  const server = createServer(async (req, res) => {
    const path = /^\/(head\.json|objects\/[a-f0-9]{64})$/.exec(req.url)?.[1]
    const bytes = path && (await readFile(join(out, path)).catch(() => undefined))
    res.writeHead(bytes ? 200 : 404).end(bytes)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const speed = createStepBuffer(2)
  const score = createStepBuffer(2)
  speed.set([10, 20])
  score.set([1, 4])
  const rules = await openSystems('http://127.0.0.1:' + server.address().port, {
    stepBuffers: { score, speed },
  })
  t.after(() => rules.dispose())
  const id = await rules.prepare(['Race'])
  assert.ok(id)
  assert.deepEqual(
    rules.staged().active.map((node) => node.output),
    ['speed', 'score'],
  )
  assert.deepEqual(rules.plan().active, [])
  assert.throws(() => rules.step(10, 0, 'score'), /Unknown Stream output/)
  assert.equal(rules.preview(10, 0, 'score'), 17)
  assert.equal(rules.preview(10, 0, 'speed'), 20)
  assert.ok(rules.stats().bytes > 0)
  assert.equal(rules.commit('wrong'), false)
  assert.equal(rules.commit(id), true)
  assert.equal(rules.step(10, 0, 'score'), 17)
  assert.equal(rules.step(10, 1, 'score'), 10)
  assert.equal(rules.step(10, 0, 'speed'), 20)
  assert.equal(rules.step(10, 0), 10)
  assert.deepEqual([...score], [1, 4])
  assert.equal(rules.stepBatch(0, 1, 'score'), score)
  assert.deepEqual([...score], [8, 4])
  assert.deepEqual([...speed], [10, 20])
  assert.equal(rules.stepBatch(0, undefined, 'speed'), speed)
  assert.deepEqual([...speed], [20, 40])
  assert.deepEqual([...score], [8, 4])
  assert.throws(() => rules.stepBatch(0, 1, 'wrong'), /Unknown Stream output/)

  // Award requires Race but explicitly runs first on the score column.
  const next = await rules.prepare(['Award', 'Legacy'])
  assert.notEqual(next, id)
  assert.equal(rules.preview(10, 0, 'score'), 37)
  assert.equal(rules.step(10, 0, 'score'), 17)
  rules.discard()
  assert.equal(rules.staged(), undefined)
  assert.throws(() => rules.preview(1, 0), /No staged/)
  assert.equal(rules.commit(next), false)
  assert.equal(rules.step(10, 0, 'score'), 17)
  assert.ok(rules.commit(await rules.prepare(['Legacy', 'Award'])))
  assert.equal(rules.step(10, 0, 'score'), 37)
  assert.equal(rules.step(10, 0, 'speed'), 20)
  assert.equal(rules.step(10, 0), 9)
  assert.deepEqual([...rules.stepBatch(0, 2, 'score')], [31, 19])
  const graph = await readGraph(out)
  assert.equal(graph.revision, rules.plan().revision)
  assert.equal(graph.nodes[0].output, 'score')
  assert.equal(graph.nodes[0].outputOrder, -1)
  assert.equal(graph.nodes[0].order, 2)
  assert.equal((await readGraph(out, { capabilities: ['step.i32.v1'] })).nodes[0].reason, 'unsupported')
})

test('reject ambiguous or invalid named outputs at authoring, publishing and activation', async (t) => {
  const { file } = await fixture(t)
  const compile = () => compileSystems(file, { target: 'wasm' })
  const { specs } = compile()
  assert.equal(specs[0].variants[0].capability, 'step.i32.v2')
  assert.deepEqual(specs[1].variants[0].data, { output: 'score', order: 0, parameter: 7 })
  assert.equal(specs.at(-1).variants[0].capability, 'step.i32.v1')
  assert.throws(() => compileSystems(file, { target: 'js' }), /wasm target/)
  for (const [change, pattern] of [
    ['order: 0', /Duplicate Stream output order/],
    ['order: 0.5', /integer/],
    ["order: 1, output: 'other'", /duplicate Effect field/],
  ]) {
    await writeFile(file, source.replace('order: -1', change))
    assert.throws(compile, pattern)
  }
  await writeFile(file, source.replace("output: 'score', ", ''))
  assert.throws(compile, /requires a named output/)
  await writeFile(file, source.replace("output: 'score'", "output: '../score'"))
  assert.throws(compile, /Invalid Stream identifier/)
  const tree = createTree()
  t.after(() => tree.dispose())
  const column = createStepBuffer(1)
  await assert.rejects(
    connectTree(tree, { operations: integerSteps, stepBuffers: { a: column, b: column } }),
    /distinct/,
  )
  await assert.rejects(connectTree(tree, { operations: { 'step.i32.v2': () => 3 } }), /Reserved/)
  const build = buildTree(tree, specs)
  const rules = await connectTree(tree, {
    operations: integerSteps,
    read: async (hash) => build.objects.get(hash),
  })
  t.after(() => rules.dispose())
  assert.ok(await rules.prepare(['Race']))
  assert.ok(rules.commit())
  specs[0].variants[0].data.order = 0
  assert.throws(() => buildTree(tree, specs), /Duplicate Stream output order/)
  const [award] = tree.rows()
  award.variants[0].data.order = 0
  tree.replace(award)
  await assert.rejects(rules.prepare(['Award']), /Duplicate Stream output order/)
  assert.equal(rules.commit(), false)
  assert.equal(rules.step(10, 0, 'score'), 17)
})
