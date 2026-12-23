import test from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { merge } from '../spike/index.mjs'
import { readCatalog } from '../spike/catalog.mjs'
import { compileParticles } from './compile-particles.mjs'
import { inspectMerge, paletteExperiment } from './catalog-demo.mjs'
import { createParticles } from './particles.mjs'

const release = await compileParticles()
const model = paletteExperiment(release)

test('the trace reproduces both compiler records and the bundled release', async () => {
  const compiled = await compileGraph(new URL('../examples/glow.stream.ts', import.meta.url))
  const result = model.build(210)
  assert.deepEqual(result.release, release)
  assert.deepEqual(merge([result.snapshot]).plan, compiled.plan)
  const { rows } = readCatalog([compiled.snapshot])
  for (const row of rows) assert.deepEqual(result.inputs[row.id + 'Key'].value, row)
})

test('all 256 slider positions show the exact hash inputs and preserve the Glow key', () => {
  const original = model.build(210)
  const seen = new Set()
  for (let to = 0; to <= 255; to++) {
    const { inputs, release: changed } = model.build(to)
    for (const [name, { hash: actual, value, key }] of Object.entries(inputs)) {
      const bytes = name === 'file' ? Uint8Array.of(30, to) : JSON.stringify(value)
      assert.equal(actual, hash('sha256', bytes))
      if (key) assert.equal(key, value.id + ':' + actual)
      assert.equal(actual === original.inputs[name].hash, name === 'GlowKey' || to === 210)
    }
    assert.equal(changed.plan.simDigest, release.plan.simDigest)
    seen.add(changed.plan.revision)
  }
  assert.equal(seen.size, 256)
  for (const invalid of [-1, NaN, 1.5, 256]) assert.throws(() => model.build(invalid))
})

test('the preview reads the edited file through the real Koota world', async (t) => {
  const world = await createParticles(model.build(211).release)
  t.after(() => world.dispose())
  await world.addEmitter()
  const { particles, glowing } = world.state()
  assert.equal(glowing, 12)
  assert.equal(particles.at(0).hue, 30)
  assert.equal(particles.at(-1).hue, 211)
})

test('independent snapshots converge on the same keys, including the invalid catalog', () => {
  for (const mode of ['split', 'same', 'conflict']) {
    const { a, b } = model.authors(mode)
    assert.equal(!!inspectMerge([a]).plan, mode !== 'split')
    assert.match(inspectMerge([b]).error, /Missing dependency: Glow/)
    const expected = inspectMerge([a, b])
    for (const order of [
      [a, b],
      [b, a],
      [b, a, a],
      [a, b, a],
    ]) {
      const result = inspectMerge(order)
      assert.deepEqual(result.keys, expected.keys)
      if (mode === 'conflict') {
        assert.equal(result.keys.length, 3)
        assert.equal(result.error, 'Conflicting definitions of Palette')
        assert.throws(() => merge([result.snapshot]), /Conflicting definitions/)
      } else {
        assert.equal(result.keys.length, 2)
        assert.deepEqual(result.plan, release.plan)
      }
    }
  }
})
