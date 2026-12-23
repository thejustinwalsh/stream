import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LoroDoc } from 'loro-crdt'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { readCatalog, rowKey, snapshotRows } from '../spike/catalog.mjs'
import { merge } from '../spike/index.mjs'
import { digest, normalize, project } from '../spike/plan.mjs'

const hues = Uint8Array.of(30, 210)
const palette = normalize({
  id: 'Palette',
  activate: 'nextFrame',
  start: null,
  end: null,
  requires: [],
  assets: [{ id: 'hues', hash: digest(hues), size: 2 }],
  systems: [],
})

test('the compiler stores the palette descriptor in a Loro register and keeps its bytes separate', async () => {
  const { plan, blobs, snapshot } = await compileGraph(new URL('../examples/glow.stream.ts', import.meta.url))
  const key = 'Palette:' + digest(JSON.stringify(palette))
  const doc = new LoroDoc()
  const features = doc.getMap('features')
  try {
    doc.import(snapshot)
    assert.equal(features.get(key), JSON.stringify(palette))
    assert.equal(rowKey(palette), key)
    assert.deepEqual(blobs.get(digest(hues)), hues)
  } finally {
    features.free()
    doc.free()
  }

  const { rows } = readCatalog([snapshot])
  const glow = rows.find((row) => row.id === 'Glow')
  const left = snapshotRows([glow])
  const right = snapshotRows([palette])
  assert.throws(() => project(readCatalog([left]).rows), /Missing dependency: Glow -> Palette/)
  for (const inputs of [[left, right], [right, left, right], [snapshot, right]]) {
    const catalog = readCatalog(inputs)
    assert.equal(catalog.rows.length, 2)
    assert.deepEqual(project(catalog.rows), plan)
    assert.deepEqual(merge([catalog.snapshot]).plan, plan)
  }
})

test('separate definitions survive import, replay and export before projection rejects them', () => {
  const other = { ...palette, assets: [{ id: 'hues', hash: digest(Uint8Array.of(30, 211)), size: 2 }] }
  const a = snapshotRows([palette])
  const b = snapshotRows([other])
  for (const inputs of [[a, b], [b, a, b]]) {
    const { rows, snapshot } = readCatalog(inputs)
    assert.deepEqual(new Set(rows), new Set([palette, other]))
    assert.throws(() => project(rows), /Conflicting definitions of Palette/)
    assert.throws(() => merge([snapshot]), /Conflicting definitions of Palette/)
  }
})

test('import checks snapshot mode, map keys and the full normalized declaration', () => {
  const doc = new LoroDoc()
  const features = doc.getMap('features')
  try {
    const read = (mode = 'snapshot') => readCatalog([doc.export({ mode })])
    features.set(rowKey(palette), JSON.stringify(palette))
    assert.throws(() => read('update'), /Expected a Loro snapshot/)
    features.set(rowKey(palette), JSON.stringify({ ...palette, assets: [] }))
    assert.throws(() => read(), /Invalid declaration snapshot/)
    features.delete(rowKey(palette))
    const extra = { ...palette, bytes: [30, 210] }
    features.set(rowKey(extra), JSON.stringify(extra))
    assert.throws(() => read(), /Invalid declaration snapshot/)
  } finally {
    features.free()
    doc.free()
  }
})
