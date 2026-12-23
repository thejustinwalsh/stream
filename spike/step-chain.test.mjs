import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTree, connectTree, createTree, createStepBuffer, integerSteps } from '@automata-pinata/stream'
import { compileEffect } from './effect-compiler.mjs'
import { compileStep, composeSteps } from './steps.mjs'

const source = (expr) =>
  'export default function f(value:number,tick:number,n:number):number { return ' + expr + ' }'
const add = compileEffect(source('(value + n) | 0'))
const scale = compileEffect(source('Math.imul(value,n)'))

test('the ordered program owns its inputs and preserves signed parameters across page boundaries', () => {
  const values = createStepBuffer(16386)
  const mutable = Buffer.from(add)
  const params = [-2147483648, -8193, -65, -64, -1, 0, 63, 64, 8192, 2147483647]
  const programs = params.map((n) => composeSteps([compileStep(mutable, n), compileStep(scale, -3)], values))
  mutable.fill(0)
  for (const [i, n] of params.entries()) {
    const program = programs[i]
    for (let lane = 0; lane < values.length; lane++) values[lane] = lane
    assert.equal(program.step(6, 1), Math.imul(6 + n, -3))
    assert.equal(program.stepBatch(1, 0), values)
    assert.equal(program.stepBatch(1, 16385), values)
    for (let lane = 0; lane < 16385; lane++) assert.equal(values[lane], Math.imul(lane + n, -3))
    assert.equal(values[16385], 16385)
  }
})

test('invalid batch bounds never mutate a lane, and foreign code or columns cannot enter the wrapper', () => {
  const v = createStepBuffer(3)
  v.set([1, 2, 3])
  const fx = compileStep(add, 1)
  for (const n of [-1, 0, 1.5, 2 ** 31]) assert.throws(() => createStepBuffer(n), RangeError)
  assert.throws(() => composeSteps([(v) => v], v))
  assert.throws(() => composeSteps([fx], new Int32Array(3)))
  assert.throws(() => composeSteps([fx]).stepBatch(1))
  assert.throws(() => compileStep(add, 1.25))
  const program = composeSteps([fx], v)
  for (const count of [-1, 4, 0.2, NaN, Infinity])
    assert.throws(() => program.stepBatch(1, count), RangeError)
  assert.deepEqual([...v], [1, 2, 3])
  assert.equal(composeSteps([], v).stepBatch(0), v)
  assert.deepEqual([...v], [1, 2, 3])
})

test('oversized compositions retain order across multiple generated functions', () => {
  const column = createStepBuffer(2)
  const inc = compileStep(add, 1)
  const twice = compileStep(scale, 2)
  const program = composeSteps([...Array(8000).fill(inc), twice, inc], column)
  assert.equal(program.step(1, 2), 16003)
  column.set([1, -2])
  program.stepBatch(0)
  assert.deepEqual([...column], [16003, 15997])
})

test('pending revision, parameter edit and withdrawal preserve the same caller-owned column', async (t) => {
  const tree = createTree()
  const stepBuffer = createStepBuffer(2)
  let allow = true
  const files = new Map()
  const reads = []
  const live = await connectTree(tree, {
    stepBuffer,
    operations: integerSteps,
    canActivate: () => allow,
    read: async (hash) => {
      reads.push(hash)
      return files.get(hash)
    },
  })
  t.after(async () => {
    await live.dispose()
    tree.dispose()
  })
  function edit(parameter) {
    const node = (id, bytes, data, requires = []) => ({
      id,
      requires,
      variants: [{ capability: 'step.i32.v1', data, assets: [{ id: 'code', bytes }] }],
    })
    const next = buildTree(tree, [node('scale', scale, 2, ['boost']), node('boost', add, parameter)])
    for (const [hash, data] of next.added) files.set(hash, data)
  }
  edit(3)
  stepBuffer.set([10, 20])
  await live.prepare(['scale'])
  assert.ok(live.commit())
  edit(4)
  allow = false
  await live.prepare(['scale'])
  assert.equal(live.commit(), false)
  assert.deepEqual([...stepBuffer], [10, 20])
  assert.deepEqual([...live.stepBatch(0)], [26, 46])
  allow = true
  assert.ok(live.commit())
  assert.deepEqual([...live.stepBatch(0, 1)], [60, 46])
  assert.equal(reads.length, 2)
  buildTree(tree, [])
  await live.prepare(['scale'])
  assert.ok(live.commit())
  assert.deepEqual([...live.stepBatch(0)], [60, 46])
})
