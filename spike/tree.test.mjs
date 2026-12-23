import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LoroDoc, VersionVector, decodeImportBlobMeta } from 'loro-crdt'
import { createTree } from './tree.mjs'

function replica(t, snapshot, options) {
  const tree = createTree(options)
  t.after(() => tree.dispose())
  if (snapshot) tree.receive(snapshot)
  return tree
}

function mode(bytes) {
  const meta = decodeImportBlobMeta(bytes, true)
  meta.partialStartVersionVector.free()
  meta.partialEndVersionVector.free()
  return meta.mode
}

const feature = (id) => ({ id, available: true, requires: [], variants: [] })
const names = (tree) => tree.rows().map((row) => row.id)

function nativeIds(replica) {
  const doc = new LoroDoc()
  const tree = doc.getTree('features')
  try {
    doc.import(replica.snapshot())
    return tree.toJSON().map((node) => node.id)
  } finally {
    tree.free()
    doc.free()
  }
}

test('ordered hierarchy, independent switches, moves without recreation and subtree deletion', (t) => {
  const author = replica(t)
  author.insert(feature('track'))
  author.insert(feature('sky'), { index: 0 })
  author.insert(feature('snow'), { parent: 'track' })
  author.insert(feature('sled'), { parent: 'track', index: 0 })
  author.insert(feature('trail'), { parent: 'sled' })
  const client = replica(t, author.snapshot())
  const [sky, track] = nativeIds(client)
  assert.deepEqual(names(client), ['sky', 'track', 'sled', 'trail', 'snow'])
  author.move('sky', { index: 1 })
  author.setAvailable('sky', false)
  author.move('sled', { parent: 'sky' })
  client.receive(author.delta(client.version()))
  assert.deepEqual(client.rows(), author.rows())
  assert.deepEqual(nativeIds(client), [track, sky])
  assert.deepEqual(
    client.rows().map((row) => row.parent),
    [null, 'track', null, 'sky', 'sled'],
  )
  assert.equal(client.rows()[2].available, false)
  author.remove('sky')
  client.receive(author.delta(client.version()))
  assert.deepEqual(names(client), ['track', 'snow'])
  assert.throws(() => client.move('trail'), /Unknown feature/)
  assert.throws(() => author.replace(feature('sled')), /Unknown feature/)
})

test('causal gaps survive duplicate and unrelated delivery, then replay and checkpoint', (t) => {
  const author = replica(t)
  author.insert(feature('base'))
  const snapshot = author.snapshot()
  const initial = author.version()
  author.insert(feature('boost'), { parent: 'base' })
  const first = author.delta(initial)
  const secondStart = author.version()
  author.setAvailable('boost', false)
  const second = author.delta(secondStart)
  const client = replica(t)
  for (const wire of [second, second, first, author.delta(author.version())]) {
    assert.deepEqual(client.receive(wire), { pending: true })
    assert.throws(() => client.snapshot(), /pending/)
    assert.throws(() => client.bootstrap(), /pending/)
    assert.deepEqual(client.rows(), [])
  }
  assert.deepEqual(client.receive(snapshot), { pending: false })
  assert.deepEqual(client.rows(), author.rows())
  assert.equal(client.rows()[1].available, false)
  for (const wire of [snapshot, first, second]) assert.deepEqual(client.receive(wire), { pending: false })

  const durable = client.snapshot()
  const cursor = client.version()
  client.dispose()
  const recovered = replica(t, durable)
  author.setAvailable('boost', true)
  recovered.receive(author.delta(cursor))
  assert.deepEqual(recovered.rows(), author.rows())
})

test('a gap on one branch permits complete updates on another', (t) => {
  const author = replica(t)
  const client = replica(t)
  const side = replica(t)
  author.insert(feature('ice'))
  const cut = author.version()
  author.insert(feature('trail'), { parent: 'ice' })
  side.insert(feature('snow'))
  client.receive(author.delta(cut))
  assert.equal(client.receive(side.snapshot()).pending, true)
  assert.deepEqual(names(client), ['snow'])
  assert.throws(() => client.snapshot(), /pending/)
  assert.equal(client.receive(author.delta(client.version())).pending, false)
  const recovered = replica(t, client.snapshot())
  assert.deepEqual(names(recovered).sort(), ['ice', 'snow', 'trail'])
})

test('concurrent authors converge on sibling order and preserve edits across a move and release', (t) => {
  const base = replica(t)
  base.insert(feature('track'))
  base.insert(feature('snow'))
  const snapshot = base.snapshot()
  const start = base.version()
  const left = replica(t, snapshot)
  const right = replica(t, snapshot)
  left.insert(feature('ice'), { parent: 'track' })
  right.insert(feature('wind'), { parent: 'track' })
  left.move('snow', { parent: 'track' })
  left.setAvailable('snow', false)
  const revision = { ...feature('snow'), variants: [{ style: 'fall' }], requires: ['wind'] }
  right.replace(revision)
  const a = left.delta(start)
  const b = right.delta(start)
  left.receive(b)
  right.receive(a)
  assert.deepEqual(left.rows(), right.rows())
  assert.deepEqual(
    left.rows().find((row) => row.id === 'snow'),
    {
      ...revision,
      available: false,
      parent: 'track',
    },
  )
  assert.deepEqual(names(left).sort(), ['ice', 'snow', 'track', 'wind'])
  const lv = VersionVector.decode(left.version())
  const rv = VersionVector.decode(right.version())
  try {
    assert.equal(lv.compare(rv), 0)
  } finally {
    lv.free()
    rv.free()
  }
})

test('concurrent replacements keep one entire revision and rows are detached copies', (t) => {
  const left = replica(t)
  left.insert(feature('road'))
  const right = replica(t, left.snapshot())
  const earlier = left.version()
  const revision = (tag) => ({ ...feature('road'), requires: [tag], variants: [{ tag }] })
  left.replace(revision('one'))
  right.replace(revision('two'))
  const a = left.delta(earlier)
  const b = right.delta(earlier)
  left.receive(b)
  right.receive(a)
  const [row] = left.rows()
  assert.ok(['one', 'two'].includes(row.requires[0]))
  assert.equal(row.requires[0], row.variants[0].tag)
  row.requires.length = 0
  assert.deepEqual(left.rows(), right.rows())
})

test('bad wire and local authoring errors leave the previous graph usable', (t) => {
  const author = replica(t)
  author.insert(feature('base'))
  const copy = replica(t, author.snapshot())
  author.insert(feature('sled'))
  const delta = author.delta(copy.version())
  const damaged = delta.slice()
  damaged[damaged.length - 1] ^= 1
  for (const bad of [damaged, delta.subarray(0, 8), new Uint8Array(), 'text']) {
    assert.throws(() => copy.receive(bad))
    assert.deepEqual(names(copy), ['base'])
  }
  assert.throws(() => copy.insert(feature('base')), /Duplicate/)
  assert.throws(() => copy.insert(feature('road'), { parent: 'gone' }), /Unknown/)
  assert.throws(() => copy.insert(feature('road'), { index: -1 }), /index/)
  assert.throws(() => copy.replace({ id: 'base', available: 0 }), /boolean/)
  assert.throws(() => copy.setAvailable('base', 'no'), /boolean/)
  copy.receive(delta)
  assert.deepEqual(copy.rows(), author.rows())
})

test('concurrent duplicate logical IDs stay visible for conflict detection', (t) => {
  const left = replica(t)
  const right = replica(t)
  left.insert(feature('same'))
  right.insert(feature('same'))
  left.receive(right.snapshot())
  assert.deepEqual(names(left), ['same', 'same'])
  assert.throws(() => left.remove('same'), /Ambiguous/)
})

test('compact bootstrap preserves the live author and both generations receive the same subsequent edits', (t) => {
  const author = replica(t)
  const empty = author.version()
  assert.equal(mode(author.bootstrap()), 'snapshot')
  author.insert(feature('track'))
  author.insert(feature('lights'), { parent: 'track' })
  const old = replica(t, author.snapshot())
  for (let i = 0; i < 96; ++i) author.replace({ ...feature('lights'), revision: i })

  const boot = author.bootstrap()
  assert.equal(mode(boot), 'shallow-snapshot')
  assert.equal(mode(author.snapshot()), 'snapshot')
  assert.ok(boot.length < author.snapshot().length)
  assert.throws(() => old.receive(boot), /subscriber/)
  old.receive(author.delta(old.version()))
  const fresh = replica(t, boot, { subscriber: true })
  assert.deepEqual(fresh.rows(), author.rows())
  assert.deepEqual(fresh.version(), author.version())
  assert.throws(() => fresh.delta(empty), /retained/)

  const cursor = author.version()
  author.move('lights', { index: 0 })
  author.setAvailable('lights', false)
  author.remove('track')
  const patch = author.delta(cursor)
  for (const reader of [old, fresh]) {
    assert.equal(reader.receive(patch, 'update').pending, false)
    assert.deepEqual(reader.rows(), author.rows())
    assert.deepEqual(reader.version(), author.version())
  }
  const copy = replica(t, fresh.snapshot(), { subscriber: true })
  assert.equal(mode(copy.snapshot()), 'shallow-snapshot')
  assert.deepEqual(copy.rows(), fresh.rows())
  assert.deepEqual(copy.version(), author.version())
  author.insert(feature('portal'))
  author.insert(feature('sparks'), { parent: 'portal' })
  copy.receive(author.snapshot(), 'snapshot')
  fresh.receive(author.delta(fresh.version()))
  assert.deepEqual(copy.rows(), author.rows())
  assert.deepEqual(copy.version(), author.version())
  assert.deepEqual(fresh.rows(), author.rows())
})

test('subscriber mode is opt-in and both full and compact subscribers reject local edits', (t) => {
  const author = replica(t)
  author.insert(feature('road'))
  for (const bytes of [author.snapshot(), author.bootstrap()]) {
    const reader = replica(t, bytes, { subscriber: true })
    assert.throws(() => reader.insert(feature('sky')), /read-only/)
    assert.throws(() => reader.replace(feature('road')), /read-only/)
    assert.throws(() => reader.setAvailable('road', false), /read-only/)
    assert.throws(() => reader.move('road'), /read-only/)
    assert.throws(() => reader.remove('road'), /read-only/)
    assert.deepEqual(reader.rows(), author.rows())
    assert.deepEqual(reader.version(), author.version())
  }
  author.remove('road')
  const empty = replica(t, author.bootstrap(), { subscriber: true })
  assert.deepEqual(empty.rows(), [])
  assert.deepEqual(empty.version(), author.version())
  assert.equal(mode(empty.snapshot()), 'shallow-snapshot')
})

test('a long chain of fresh author IDs retains identical cursors across full and compact clones', (t) => {
  const author = replica(t)
  author.insert(feature('track'))
  for (let i = 0; i < 32; i++) {
    const ci = replica(t, author.snapshot())
    ci.setAvailable('track', Boolean(i % 2))
    author.receive(ci.delta(author.version()))
  }
  const old = replica(t, author.snapshot())
  const fresh = replica(t, author.bootstrap(), { subscriber: true })
  assert.deepEqual(old.version(), fresh.version())
  assert.deepEqual(old.rows(), fresh.rows())
  author.insert(feature('bridge'), { parent: 'track' })
  const latest = author.delta(fresh.version())
  for (const client of [old, fresh]) {
    client.receive(latest)
    assert.deepEqual(client.version(), author.version())
    assert.deepEqual(client.rows(), author.rows())
  }
})
