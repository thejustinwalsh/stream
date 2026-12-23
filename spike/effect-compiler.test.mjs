import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileEffect } from './effect-compiler.mjs'
import { buildEffect } from './effect-build.mjs'
import { compileStep } from './steps.mjs'
import pulse from '../examples/pulse.ts'
import offset from '../examples/offset.ts'
import scale from '../examples/scale.ts'

const values = [-2147483648, -2147483647, -65, -64, -3, -1, 0, 1, 2, 3, 4, 63, 64, 2147483647]
const source = (expression) =>
  `export default function effect(value: number, tick: number, parameter: number): number {
  return ${expression}
}`

test('the JS target applies the same i32 conversion and argument order as Wasm', async () => {
  const inputs = [-0, 1.9, -3.9, 2 ** 32 + 4, NaN, Infinity, '4', false, undefined, null]
  for (const expression of [
    'value',
    'tick < parameter ? Math.imul(value, parameter) : tick',
    '(value + tick) | 0',
    '17',
  ]) {
    const { js, wasm } = buildEffect(source(expression))
    const { default: reference } = await import('data:text/javascript;base64,' + js.toString('base64'))
    const { step } = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports
    for (const value of inputs)
      for (const tick of inputs)
        for (const parameter of inputs)
          assert.equal(reference(value, tick, parameter), step(value, tick, parameter))
    for (const method of [step, reference]) {
      const calls = []
      const value = (n) => ({
        valueOf() {
          calls.push(n)
          return n
        },
      })
      method(value(1), value(2), value(3))
      assert.deepEqual(calls, [1, 2, 3])
      assert.throws(() => method(1, 2, 3n), TypeError)
    }
    const multiply = Math.imul
    try {
      Math.imul = () => -7
      assert.equal(reference(5, 1, 2), step(5, 1, 2))
    } finally {
      Math.imul = multiply
    }
  }
})

for (const [name, reference] of Object.entries({ pulse, offset, scale })) {
  test(name + ' matches its TypeScript implementation across signed i32 inputs', () => {
    // Only the test imports these fixed, trusted fixtures as reference functions.
    const url = new URL('../examples/' + name + '.ts', import.meta.url)
    const text = readFileSync(url, 'utf8')
    const bytes = compileEffect(text, url.pathname)
    assert.deepEqual(compileEffect('// comment\n' + text), bytes)
    const module = new WebAssembly.Module(bytes)
    assert.deepEqual(WebAssembly.Module.imports(module), [])
    assert.deepEqual(WebAssembly.Module.exports(module), [{ name: 'step', kind: 'function' }])
    for (const parameter of values) {
      const step = compileStep(bytes, parameter)
      for (const value of values)
        for (const tick of values) assert.equal(step(value, tick), reference(value, tick, parameter))
    }
  })
}

test('constants, signed remainder, unsigned comparisons and subtraction preserve JS semantics', () => {
  for (const n of values) assert.equal(compileStep(compileEffect(source(String(n))), 0)(0, 0), n)

  const compare = compileStep(
    compileEffect(source('(tick >>> 0) >= (value >>> 0) ? (value - parameter) | 0 : (tick % -3) | 0')),
    1,
  )
  const signed = compileStep(compileEffect(source('tick < 3 ? 1 : 0')), 0)
  for (const tick of values) {
    assert.equal(signed(0, tick), tick < 3 ? 1 : 0)
    for (const value of values)
      assert.equal(compare(value, tick), tick >>> 0 >= value >>> 0 ? (value - 1) | 0 : (tick % -3) | 0)
  }
})

test('all branches must be pure, closed and nontrapping, even when unreachable', () => {
  for (const [expression, message] of [
    ['value + parameter', /wrap sums/i],
    ['(value * parameter) | 0', /Math.imul/],
    ['value / 2', /unsupported/i],
    ['tick % 0 === 0 ? value : 0', /nonzero/],
    ['(tick % parameter) | 0', /nonzero/],
    ['tick % 3', /unsupported/i],
    ['tick >>> 0', /unsupported/i],
    ['(tick >>> 0) < parameter ? value : 0', /signed and unsigned/],
    ['(value + 1) < 0 ? 1 : 0', /wrap sums/i],
    ['0.125', /i32/],
    ['-0', /i32/],
    ['2147483648', /i32/],
    ['NaN', /unknown/i],
    ['parameter++', /unsupported/i],
    ['value = 0', /unsupported/i],
    ['1 === 1 ? value : Math.random()', /Math.imul/],
    ['Math["imul"](value, parameter)', /Math.imul/],
    ['Math.imul(value, parameter, tick)', /Math.imul/],
    ['Math.imul(...args)', /Math.imul/],
    ['Math.imul(value, outside)', /unknown/i],
    ['globalThis.value', /unsupported/i],
    ['effect(value, tick, parameter)', /Math.imul/],
    ['tick ? value : 0', /comparison/],
  ]) {
    assert.throws(() => compileEffect(source(expression), 'broken.ts'), message, expression)
  }
  assert.throws(() => compileEffect(source('Date.now()'), 'bad.ts'), /bad\.ts:2:10 stream\/effect:/)
})

test('rejects side effects, malformed TypeScript, additional code and unsupported signatures', () => {
  const valid = source('Math.imul(value, parameter)')
  for (const invalid of [
    'import "other";\n' + valid,
    valid + '\nconsole.log("unexpected")',
    valid.replace('function', 'async function'),
    valid.replace('function', 'function*'),
    valid.replace('function effect', 'function Math'),
    valid.replace('value:', 'this:'),
    valid.replace('tick:', 'Math:'),
    valid.replace('tick:', 'value:'),
    valid.replace('tick:', 'tick?:'),
    valid.replace('tick: number', 'tick: number = Date.now()'),
    valid.replace('tick: number,', ''),
    valid.replace('number', 'string'),
    valid.replace('return', 'while (true) {} return'),
    valid.replace('return', 'return;'),
    valid.replace('return', 'return ('),
  ])
    assert.throws(() => compileEffect(invalid), /effect\.ts:\d+:\d+ stream\/effect:/, invalid)
})
