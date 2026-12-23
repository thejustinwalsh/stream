import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import test from 'node:test'
import { createPeerDemo } from './peer-demo.mjs'

function open(t) {
  const demo = createPeerDemo()
  t.after(() => demo.dispose())
  return demo
}

function checkPalette(peer, to, available) {
  assert.deepEqual(peer.hues, [30, to])
  assert.equal(peer.hash, hash('sha256', Uint8Array.of(30, to)))
  assert.equal(peer.size, 2)
  assert.equal(peer.available, available)
  assert.equal(peer.glow, available ? 'eligible' : 'blocked')
  assert.equal(peer.reason, available ? null : 'dependency')
  const [palette, glow] = peer.graph.nodes
  assert.equal(palette.reason, available ? null : 'unavailable')
  assert.deepEqual(glow.requires, ['palette'])
  if (available) assert.equal(palette.assets[0].hash, peer.hash)
}

test('the authors edit the same snapshot offline and keep their updates until delivery', (t) => {
  const demo = open(t)
  const initial = demo.state()
  checkPalette(initial.a, 135, true)
  checkPalette(initial.b, 210, false)
  assert.equal(initial.a.missing, null)
  assert.equal(initial.b.missing, null)
  assert.equal(initial.converged, false)
  assert.deepEqual(initial.vectors, { a: [6, 1, 0], b: [6, 0, 1] })
  assert.deepEqual(initial.sent, { a: false, b: false })
  for (const bytes of Object.values(initial.bytes)) assert.ok(bytes > 0 && bytes < initial.snapshotBytes)
  demo.replay()
  demo.enable()
  assert.deepEqual(demo.state(), initial)
})

for (const [first, second] of [
  ['a', 'b'],
  ['b', 'a'],
]) {
  test(`deliver ${first} first, replay both edits, and enable the merged palette`, (t) => {
    const demo = open(t)
    const initial = demo.state()
    demo.send(first)
    const midway = demo.state()
    assert.equal(midway.sent[first], true)
    assert.equal(midway.sent[second], false)
    assert.deepEqual(midway[first], initial[first])
    assert.deepEqual(midway.vectors[first], initial.vectors[first])
    assert.deepEqual(midway.vectors[second], [6, 1, 1])
    checkPalette(midway[second], 135, false)
    if (first === 'a') assert.equal(midway.b.missing, initial.a.hash)
    else assert.deepEqual(midway.a.graph, midway.b.graph)
    assert.equal(midway.converged, false)

    demo.send(second)
    const merged = demo.state()
    assert.equal(merged.converged, true)
    assert.deepEqual(merged.vectors, { a: [6, 1, 1], b: [6, 1, 1] })
    checkPalette(merged.a, 135, false)
    assert.deepEqual(merged.b, { ...merged.a, missing: initial.a.hash })
    demo.fetch()
    assert.deepEqual(demo.state(), merged)
    demo.replay()
    assert.deepEqual(demo.state(), { ...merged, replayed: true })

    demo.enable()
    const enabled = demo.state()
    assert.equal(enabled.enabled, true)
    assert.ok(enabled.enableBytes > 0)
    assert.equal(enabled.converged, true)
    assert.deepEqual(enabled.vectors, { a: [6, 1, 2], b: [6, 1, 2] })
    assert.deepEqual(enabled.a, initial.a)
    assert.deepEqual(enabled.b, { ...initial.a, missing: initial.a.hash })
    demo.replay()
    assert.deepEqual(demo.state(), enabled)

    assert.equal(enabled.fetchedBytes, 0)
    demo.fetch()
    const fetched = demo.state()
    assert.deepEqual(fetched, { ...enabled, b: enabled.a, fetchedBytes: 2 })
    demo.fetch()
    assert.deepEqual(demo.state(), fetched)

    demo.reset()
    const reset = demo.state()
    assert.deepEqual(reset.a, initial.a)
    assert.deepEqual(reset.b, initial.b)
    assert.deepEqual(reset.sent, initial.sent)
    assert.deepEqual(reset.vectors, initial.vectors)
    assert.equal(reset.replayed, false)
    assert.equal(reset.enabled, false)
    assert.equal(reset.fetchedBytes, 0)
    assert.equal(reset.converged, false)
  })
}

test('the authored packets refer to the same base operation until B sees both edits', (t) => {
  const demo = open(t)
  const before = demo.state()
  const [a, b] = demo.history()
  assert.equal(a.id, 'A·1')
  assert.equal(a.field, 'definition')
  assert.equal(JSON.parse(a.value).variants[0].assets[0].hash, before.a.hash)
  assert.deepEqual(a.parents, ['Base·6'])
  assert.deepEqual(b, { id: 'B·1', parents: a.parents, field: 'available', value: false })
  assert.deepEqual(demo.state(), before)
  demo.send('b')
  demo.send('a')
  demo.replay()
  assert.deepEqual(demo.history(), [a, b])
  demo.enable()
  assert.deepEqual(demo.history(), [
    a,
    b,
    { id: 'B·2', parents: ['A·1', 'B·1'], field: 'available', value: true },
  ])
  demo.reset()
  assert.equal(demo.history().length, 2)
})
