import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LoroTree } from 'loro-crdt'
import { createTree } from './tree.mjs'
import { buildTree } from './tree-build.mjs'
import { encodeRelease, encodeCatchUp, openTreeFeed } from './distribution.mjs'
import { digest } from './plan.mjs'

const specs = (value, color = 17) => [
  {
    id: 'halo',
    variants: [
      { capability: 'paint-v1', data: value, assets: [{ id: 'paint', bytes: Uint8Array.of(color) }] },
    ],
  },
]

function fixture(t) {
  const author = createTree()
  const cdn = new Map()
  const reads = []
  const read = (hash, { size }) => {
    reads.push(hash)
    const bytes = cdn.get('objects/' + hash)
    assert.equal(bytes.byteLength, size)
    return bytes
  }
  const feed = openTreeFeed({ read })
  t.after(() => {
    author.dispose()
    feed.dispose()
  })
  let previous
  const publish = (rows) => {
    const release = encodeRelease(buildTree(author, rows), previous)
    for (const [path, bytes] of release.files) cdn.set(path, bytes)
    previous = JSON.parse(JSON.stringify(release.head))
    return previous
  }
  return { author, feed, publish, cdn, reads, read }
}

test('feed readers share one tree traversal but receive detached rows only after acceptance', async (t) => {
  const { publish, read } = fixture(t)
  const first = publish(specs({ colors: [1] }))
  const second = publish(specs({ colors: [2] }))
  let reject = true
  const feed = openTreeFeed({
    read,
    acceptHead(head) {
      if (head.sequence === 2) {
        assert.deepEqual(feed.tree.rows(), original)
        if (reject) throw Error('refused')
      }
    },
  })
  t.after(feed.dispose)
  const view = feed.tree
  assert.deepEqual(view.rows(), [])
  const traversal = t.mock.method(LoroTree.prototype, 'toJSON')
  await feed.update(first)
  const original = view.rows()
  const draft = view.rows()
  assert.notEqual(draft, original)
  assert.notEqual(draft[0].variants, original[0].variants)
  draft[0].variants[0].data.colors[0] = 9
  draft[0].variants[0].assets.length = 0
  draft.pop()
  assert.equal(await feed.update(first), false)
  assert.deepEqual(view.rows(), original)
  assert.equal(original[0].variants[0].data.colors[0], 1)
  assert.equal(traversal.mock.callCount(), 1)

  await assert.rejects(feed.update(second), /refused/)
  assert.deepEqual(view.rows(), original)
  reject = false
  assert.equal(await feed.update(second), true)
  assert.equal(view.rows()[0].variants[0].data.colors[0], 2)
  assert.equal(original[0].variants[0].data.colors[0], 1)
  assert.equal(traversal.mock.callCount(), 3)
  feed.dispose()
  assert.throws(() => view.rows())
})

test('a published catch-up spans missed changes and preserves the canonical head', async (t) => {
  const { feed, publish, cdn, reads, author } = fixture(t)
  const start = publish(specs(1))
  await feed.update(start)
  publish(specs(2))
  publish([])
  const target = publish(specs(3))
  const base = cdn.get('objects/' + start.snapshot.hash)
  const snapshot = cdn.get('objects/' + target.snapshot.hash)
  assert.throws(() => encodeCatchUp(base, base, target), /target/)
  assert.throws(() => encodeCatchUp(snapshot, snapshot, target), /advance/)
  const update = encodeCatchUp(base, snapshot, target)
  assert.equal(update.files.size, 1)
  for (const [name, bytes] of update.files) cdn.set(name, bytes)
  assert.ok(await feed.update(update.head))
  assert.deepEqual(author.rows(), feed.tree.rows())
  assert.equal(await feed.update(target), false)
  assert.deepEqual(reads, [start.snapshot.hash, update.head.patch.hash])
})

test('static release files, no-op builds, durable CI restart and bootstrap on the latest snapshot', async (t) => {
  const { author, feed, publish, cdn, reads } = fixture(t)
  const first = publish(specs(1))
  assert.equal(first.sequence, 1)
  assert.equal(first.patch, undefined)
  assert.equal(cdn.size, 2)
  const noop = encodeRelease(buildTree(author, specs(1)), first)
  assert.deepEqual(noop.head, first)
  assert.equal(noop.files.size, 0)
  const next = publish(specs(2))
  assert.equal(next.patch.from, first.snapshot.hash)
  assert.equal(cdn.size, 4)
  for (const [path, bytes] of cdn) assert.equal(path, 'objects/' + digest(bytes))
  assert.equal(await feed.update(next), true)
  assert.deepEqual(reads, [next.snapshot.hash])
  const restored = createTree()
  t.after(() => restored.dispose())
  restored.receive(feed.tree.snapshot())
  const build = buildTree(restored, specs(3, 20))
  assert.throws(() => encodeRelease(build, first), /different release/)
  const release = encodeRelease(build, next)
  assert.equal(release.head.sequence, 3)
  assert.equal(release.files.size, 3)
})

test('ordered updates use one patch, skip a release via checkpoint and reject replays', async (t) => {
  const { author, feed, publish, reads } = fixture(t)
  const view = feed.tree
  const first = publish(specs(1))
  const second = publish(specs(2))
  publish(specs(3))
  const last = publish([])
  const results = await Promise.all([first, second, second, last].map((head) => feed.update(head)))
  assert.deepEqual(results, [true, true, false, true])
  assert.deepEqual(reads, [first.snapshot.hash, second.patch.hash, last.snapshot.hash])
  await assert.rejects(feed.update(second), /sequence/)
  await assert.rejects(feed.update({ ...last, state: first.state }), /sequence/)
  assert.deepEqual(view.rows(), author.rows())
  assert.deepEqual(view.rows(), [])
  assert.deepEqual(feed.head, last)
})

test('an alternate catch-up base at N+1 falls back to the verified checkpoint', async (t) => {
  const { feed, publish, cdn, reads } = fixture(t)
  const start = publish(specs(1))
  const prior = publish(specs(2))
  await feed.update(prior)
  const next = publish(specs(3))
  const alternate = encodeCatchUp(
    cdn.get('objects/' + start.snapshot.hash),
    cdn.get('objects/' + next.snapshot.hash),
    next,
  )
  assert.ok(await feed.update(alternate.head))
  assert.deepEqual(reads, [prior.snapshot.hash, next.snapshot.hash])
  assert.equal(feed.head.state, next.state)
})

test('corrupt patch, wrong target and missing causal history leave the live tree intact', async (t) => {
  const { feed, publish, cdn } = fixture(t)
  const first = publish(specs(1))
  await feed.update(first)
  const previous = feed.tree.rows()
  const second = publish(specs(2))
  const third = publish(specs(3))
  const { patch } = second
  await assert.rejects(feed.update({ ...second, state: third.state }), /state mismatch/)
  await assert.rejects(
    feed.update({ ...second, patch: { ...third.patch, from: patch.from } }),
    /predecessors/,
  )
  const path = 'objects/' + patch.hash
  const bytes = cdn.get(path)
  cdn.set(path, new Uint8Array(bytes.byteLength))
  await assert.rejects(feed.update(second), /integrity/)
  assert.deepEqual(feed.head, first)
  assert.deepEqual(feed.tree.rows(), previous)
  cdn.set(path, bytes)
  assert.equal(await feed.update(second), true)
})

test('later sequence on an independent history cannot replace a running replica', async (t) => {
  const { feed, publish, cdn } = fixture(t)
  const first = publish(specs(1))
  await feed.update(first)
  const fork = fixture(t)
  fork.publish(specs(1))
  fork.publish(specs(2))
  const later = fork.publish(specs(3))
  for (const [path, bytes] of fork.cdn) cdn.set(path, bytes)
  await assert.rejects(feed.update(later), /history/)
  assert.deepEqual(feed.head, first)
})

test('reads serialize, abort before commit, and retry from the last accepted head', async (t) => {
  const { publish, read, reads } = fixture(t)
  const first = publish(specs(1))
  const second = publish(specs(2))
  const gate = Promise.withResolvers()
  const feed = openTreeFeed({
    read: async (...args) => {
      const bytes = read(...args)
      await gate.promise
      return bytes
    },
  })
  t.after(() => feed.dispose())
  const cancel = new AbortController()
  const failed = feed.update(first, cancel.signal)
  const queued = feed.update(second)
  await Promise.resolve()
  assert.deepEqual(reads, [first.snapshot.hash])
  cancel.abort()
  gate.resolve()
  await assert.rejects(failed, { name: 'AbortError' })
  assert.equal(await queued, true)
  assert.deepEqual(reads, [first.snapshot.hash, second.snapshot.hash])
  assert.deepEqual(feed.head, second)
})
