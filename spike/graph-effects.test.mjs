import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { trait } from 'koota'
import { declarations, Effect } from '../dist/declarations.js'
import { compileGraph, declarationsFrom } from './compiler.mjs'
import { buildEffect } from './effect-build.mjs'
import { inspectGraph } from './purity.mjs'
import { compileStep } from './steps.mjs'

const graph = `'use stream'
import { trait, defineStream, Effect } from '@automata-pinata/stream'
const Boost = trait()
const { feature } = defineStream({ Boost })
`
const arrow = '(value: number, tick: number, parameter: number): number => '
const add = `Effect({ step: ${arrow}(value + parameter) | 0 })`

async function fixture(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-graph-effects-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'boost.ts')
  await writeFile(file, graph + source)
  return file
}

function step(file, inputs, expectedParameter) {
  const [declaration] = declarationsFrom(file, inputs)
  assert.equal(declaration.id, 'Boost')
  assert.equal(declaration.parts.length, 1)
  const [{ kind, parameter, source }] = declaration.parts
  assert.equal(kind, 'effect')
  assert.equal(parameter, expectedParameter)
  const { js, wasm } = buildEffect(source)
  assert.match(js.toString(), /export/)
  return compileStep(wasm, parameter)
}

test('a graph can select complete inline Effect tuples with independently typed steps', async (t) => {
  const file = await fixture(
    t,
    `
    import { Effect as Run } from '@automata-pinata/stream'
    export default function graph({ enabled, amount }: { enabled: boolean; amount: number }) {
      const effect = enabled
        ? Run({ parameter: amount, step: ${arrow}{ return tick === 0 ? Math.imul(value, parameter) : value } })
        : ${add}
      return [feature(Boost, effect)]
    }`,
  )
  const active = step(file, { enabled: true, amount: -3 }, -3)
  assert.equal(active(10, 0), -30)
  assert.equal(active(10, 1), 10)
  assert.equal(step(file, { enabled: false }, 0)(10, 0), 10)
  await assert.rejects(compileGraph(file, { inputs: { enabled: false } }), /unsupported system effect/)
  for (const amount of [2147483648, -2147483649, 1.5, '2', false])
    assert.throws(() => declarationsFrom(file, { enabled: true, amount }), /Expected an integer/)
})

test('only named i32 factory inputs freeze into step operands, preserving local names and comments', async (t) => {
  const file = await fixture(
    t,
    `
    export default function graph({ win: first, tick, imul, divisor }) {
      return [feature(Boost, Effect({
        step: ${arrow}value === 1
          ? Math.imul(first, tick) /* first 🏆 */
          : ((first % divisor) | 0)
      }))]
    }`,
  )
  const run = step(file, { win: -7, divisor: 3 }, 0)
  assert.equal(run(1, 5), -35)
  assert.equal(run(2, 5), -1)
  assert.equal(step(file, { win: 2147483647, divisor: 3 }, 0)(1, 2), -2)
  assert.throws(() => declarationsFrom(file, { win: 1, divisor: 0 }), /nonzero i32/)
  assert.throws(() => declarationsFrom(file, { divisor: 2 }), /Missing graph input win/)
  for (const win of [0.5, 2147483648, -2147483649, '1', false, Uint8Array.of(1)])
    assert.throws(() => declarationsFrom(file, { win, divisor: 2 }), /signed i32 graph input/)
})

test('inspection rejects unsupported arrows even in an unused branch, without lifting graph purity', () => {
  const inspect = (source) => inspectGraph('race.stream.ts', graph + source)
  for (const expr of [
    'Date.now()',
    'tick === 0 ? value : Math.random()',
    'tick === 0 ? value : capture',
    'value + parameter',
    '{ value++; return value }',
  ])
    assert.throws(
      () =>
        inspect(`const capture = 1
        export default [feature(Boost, true ? ${add} : Effect({ step: ${arrow}${expr} }))]`),
      /race\.stream\.ts:\d+:\d+ stream\/pure-graph: Effect\.step/,
      expr,
    )
  for (const input of [
    '{}',
    '{ step: fn }',
    '{ step: "source" }',
    '{ step: Uint8Array.of(0) }',
    '{ step: (x, y, z) => x }',
    '{ step: function (x: number, y: number, z: number): number { return x } }',
    `{ step: async ${arrow}value }`,
    `{ step: ${arrow}value, step: ${arrow}tick }`,
    `{ step: ${arrow}value, source: "code" }`,
    `{ step: ${arrow}value, parameter: () => 1 }`,
    `{ step: ${arrow}value }, 42`,
    `{ ['step']: ${arrow}value }`,
  ])
    assert.throws(
      () =>
        inspect(`const fn = () => 1
        export default [feature(Boost, Effect(${input}))]`),
      /stream\/pure-graph/,
      input,
    )
  assert.throws(() => inspect(`export default [{ step: ${arrow}value }]`), /Unsupported ArrowFunction/)
})

test('manual records, runtime callbacks and duplicate effects cannot enter a feature', async (t) => {
  const Boost = trait()
  const feature = declarations({ Boost })
  for (const step of [() => assert.fail('called'), 'source', Uint8Array.of(0)])
    assert.throws(() => feature(Boost, Effect({ step })), /checked by the Stream compiler/)
  const file = await fixture(t, `export default [feature(Boost, ${add}, ${add})]`)
  assert.throws(() => declarationsFrom(file), /duplicate directive/)
  await writeFile(
    file,
    `export default [{ id: 'Boost', parts: [{ kind: 'effect', parameter: 1, source: 'code' }] }]`,
  )
  assert.throws(() => declarationsFrom(file), /checked by the Stream compiler/)
})
