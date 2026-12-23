import assert from 'node:assert/strict'
import test from 'node:test'
import { createReplicas } from './replicas.mjs'

function open(t) {
  const lab = createReplicas()
  t.after(() => lab.dispose())
  return lab
}

function checkSync(lab) {
  const preview = lab.state()
  assert.equal(preview.pending, true)
  assert.equal(lab.sync(), true)
  const result = lab.state()
  assert.equal(result.pending, false)
  assert.equal(result.edits, 0)
  for (const key of ['delta', 'snapshot']) {
    const replica = result[key]
    assert.equal(replica.matches, true)
    assert.deepEqual(replica.graph, result.author.graph)
    assert.equal(replica.palette, result.author.palette)
    assert.equal(replica.pattern, result.author.pattern)
    assert.equal(replica.treeBytes, preview[key].treeBytes)
    assert.equal(replica.blobBytes, preview[key].blobBytes)
    assert.deepEqual(replica.missing, preview[key].missing)
  }
  return result
}

test('both replicas start from a full snapshot and fetch the two print objects separately', (t) => {
  const lab = open(t)
  const { author, delta, snapshot, pending } = lab.state()
  assert.equal(pending, false)
  assert.equal(lab.sync(), false)
  assert.deepEqual(delta, snapshot)
  assert.deepEqual(delta.graph, author.graph)
  assert.equal(delta.palette, 'cobalt')
  assert.equal(delta.pattern, 'arcs')
  assert.ok(delta.treeBytes > 0)
  assert.deepEqual(delta.missing, author.graph.nodes.flatMap((node) => node.assets))
  assert.equal(delta.blobBytes, Buffer.byteLength('{"palette":"cobalt"}{"pattern":"arcs"}'))
})

test('an edit leaves both readers alone until sync and sends only the new object', (t) => {
  const lab = open(t)
  const start = lab.state()
  lab.editPalette()
  const { author, delta, snapshot, edits } = lab.state()
  assert.equal(edits, 1)
  assert.equal(author.palette, 'coral')
  assert.ok(delta.treeBytes > 0 && delta.treeBytes < snapshot.treeBytes)
  for (const replica of [delta, snapshot]) {
    assert.equal(replica.matches, false)
    assert.deepEqual(replica.graph, start.author.graph)
    assert.equal(replica.palette, 'cobalt')
    assert.deepEqual(replica.missing, author.graph.nodes.find((node) => node.id === 'palette').assets)
    assert.equal(replica.blobBytes, Buffer.byteLength('{"palette":"coral"}'))
  }
  checkSync(lab)
})

test('removing a prerequisite and restoring it from cache both cost zero object bytes', (t) => {
  const lab = open(t)
  const start = lab.state()
  lab.togglePattern()
  const removed = checkSync(lab)
  assert.equal(removed.author.pattern, null)
  assert.deepEqual(removed.author.graph.nodes.map((node) => node.id), ['palette', 'print'])
  assert.deepEqual(removed.author.graph.nodes.at(-1).requires, ['palette'])
  lab.togglePattern()
  const restored = checkSync(lab)
  assert.deepEqual(restored.author.graph, start.author.graph)
  for (const { delta, snapshot } of [removed, restored]) {
    for (const replica of [delta, snapshot]) {
      assert.ok(replica.treeBytes > 0)
      assert.equal(replica.blobBytes, 0)
      assert.deepEqual(replica.missing, [])
    }
  }
})

test('a delta spans every unsent edit, even when the final graph matches again', (t) => {
  const lab = open(t)
  lab.editPalette()
  lab.editPalette()
  assert.equal(lab.state().edits, 2)
  assert.equal(checkSync(lab).delta.blobBytes, Buffer.byteLength('{"palette":"orchid"}'))
  lab.togglePattern()
  lab.togglePattern()
  const { delta, snapshot } = lab.state()
  assert.equal(delta.matches, true)
  assert.equal(snapshot.matches, true)
  assert.equal(delta.blobBytes, 0)
  assert.ok(delta.treeBytes > 0)
  checkSync(lab)
})
