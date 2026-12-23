import assert from 'node:assert/strict'
import test from 'node:test'
import { measurePaletteEdits } from './delta-compare.mjs'

test('the delta can overtake the snapshot for the same palette and missing file', () => {
  const run = measurePaletteEdits(16)
  const start = run[0]
  assert.ok(start.delta.treeBytes < start.snapshot.treeBytes)
  const later = run.find((p) => p.palette === start.palette && p.delta.treeBytes > p.snapshot.treeBytes)
  assert.ok(later)
  assert.deepEqual(later.delta.missing, start.delta.missing)
})

test('both clients keep cobalt and need exactly the same files at every step', () => {
  const run = measurePaletteEdits(16)
  assert.equal(run.length, 16)
  for (const [i, { edits, palette, delta, snapshot }] of run.entries()) {
    assert.equal(edits, i + 1)
    assert.equal(palette, ['coral', 'orchid', 'cobalt'][i % 3])
    assert.equal(delta.palette, 'cobalt')
    assert.equal(snapshot.palette, 'cobalt')
    assert.deepEqual(delta.missing, snapshot.missing)
    assert.equal(delta.blobBytes, snapshot.blobBytes)
    assert.equal(delta.blobBytes, palette === 'cobalt' ? 0 : Buffer.byteLength(JSON.stringify({ palette })))
  }
})
