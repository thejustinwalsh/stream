import assert from 'node:assert/strict'
import test from 'node:test'
import { planRetention } from './retention.mjs'
import { digest } from './plan.mjs'
import { createTree } from './tree.mjs'
import { buildTree } from './tree-build.mjs'
import { encodeRelease, openTreeFeed } from './distribution.mjs'

const ref = (name) => ({ hash: digest(name), size: name.length })
const list = (...names) => names.map(digest).sort()
function release(sequence, publishedAt, ...assets) {
  const head = {
    schema: 1,
    sequence,
    state: digest('logical-' + sequence),
    snapshot: ref('snapshot-' + sequence),
    bootstrap: ref('cold-' + sequence),
  }
  if (sequence > 1) head.patch = { ...ref('patch-' + sequence), from: digest('snapshot-' + (sequence - 1)) }
  return { head, publishedAt, objects: list(...assets) }
}

test('only the latest release and its direct patch base are required without grace or pins', () => {
  const history = [
    release(1, 0, 'old', 'shared'),
    release(2, 100, 'middle', 'shared'),
    release(3, 101, 'shared', 'new', 'shared'),
  ]
  const before = structuredClone(history)
  const plan = planRetention(history, { now: 101, graceMs: 0 })
  assert.deepEqual(plan.keep, list('snapshot-3', 'cold-3', 'patch-3', 'snapshot-2', 'new', 'shared'))
  assert.deepEqual(plan.retire, list('snapshot-1', 'cold-1', 'cold-2', 'patch-2', 'old', 'middle'))
  assert.deepEqual(history, before)
  assert.deepEqual(planRetention(history, { now: 101, graceMs: 0 }), plan)
  for (const unrelated of ['untracked', 'logical-1', 'logical-2', 'logical-3']) {
    assert.ok(!plan.keep.includes(digest(unrelated)) && !plan.retire.includes(digest(unrelated)))
  }
})

test('grace starts at replacement and expires at the exact boundary', () => {
  const history = [release(1, 0, 'old'), release(2, 90_000, 'new')]
  assert.deepEqual(planRetention(history, { now: 90_099, graceMs: 100 }).retire, [])
  assert.deepEqual(planRetention(history, { now: 90_100, graceMs: 100 }).retire, list('cold-1', 'old'))
  // A long interval added to a timestamp must not overflow integer precision.
  assert.deepEqual(
    planRetention(history, { now: Number.MAX_SAFE_INTEGER, graceMs: Number.MAX_SAFE_INTEGER }).retire,
    [],
  )
})

test('an older session pins every file needed to restart its release independently of the latest', () => {
  const history = [
    release(1, 0, 'gone'),
    release(2, 1, 'pinned'),
    release(3, 2, 'gone'),
    release(4, 3, 'active'),
  ]
  const expected = {
    keep: list(
      'snapshot-1',
      'snapshot-2',
      'cold-2',
      'patch-2',
      'pinned',
      'snapshot-3',
      'snapshot-4',
      'cold-4',
      'patch-4',
      'active',
    ),
    retire: list('cold-1', 'cold-3', 'patch-3', 'gone'),
  }
  const clock = { now: 1_000, graceMs: 10 }
  assert.deepEqual(planRetention(history, { ...clock, inUse: [2, 2] }), expected)
  assert.deepEqual(planRetention(history, { ...clock, inUse: new Set([2, 4]) }), expected)
  assert.ok(planRetention(history, clock).retire.includes(digest('pinned')))
})

test('cold-only releases, catch-up patches and shared hashes across roles stay protected', () => {
  const history = [release(1, 0, 'snapshot-3'), release(2, 0, 'patch-3'), release(3, 0, 'cold-1')]
  delete history[1].head.bootstrap
  delete history[1].head.patch
  history[2].head.patch.from = history[0].head.snapshot.hash
  const plan = planRetention(history, { now: 0, graceMs: 0 })
  assert.deepEqual(plan.keep, list('snapshot-1', 'cold-1', 'snapshot-3', 'cold-3', 'patch-3'))
  assert.deepEqual(plan.retire, list('snapshot-2'))
  delete history[2].head.patch
  assert.deepEqual(
    planRetention(history, { now: 0, graceMs: 0 }).retire,
    list('snapshot-1', 'snapshot-2', 'patch-3'),
  )
})

test('malformed or incomplete ledgers and unknown pins fail closed even for expired releases', () => {
  const one = release(1, 1, 'old')
  const two = release(2, 2, 'new')
  const valid = [one, two]
  const clock = { now: 10, graceMs: 1 }
  const head = (item, patch) => ({ ...item, head: { ...item.head, ...patch } })
  for (const history of [
    null,
    [],
    [undefined],
    [two],
    [one, one],
    [one, release(3, 2)],
    [two, one],
    [{ ...one, publishedAt: 3 }, two],
    [one, { ...two, publishedAt: 11 }],
    [{ ...one, publishedAt: NaN }, two],
    [{ ...one, objects: undefined }, two],
    [{ ...one, objects: ['bad'] }, two],
    [{ ...one, objects: ['A'.repeat(64)] }, two],
    [head(one, { schema: 2 }), two],
    [head(one, { state: 'bad' }), two],
    [head(one, { snapshot: undefined }), two],
    [head(one, { bootstrap: null }), two],
    [head(one, { snapshot: { ...one.head.snapshot, size: 0 } }), two],
    [head(one, { patch: two.head.patch }), two],
    [one, head(two, { patch: { ...two.head.patch, from: digest('unknown-base') } })],
    [one, head(two, { patch: { ...two.head.patch, size: 1.2 } })],
    [one, head(two, { bootstrap: { ...one.head.snapshot, size: 100 } })],
  ])
    assert.throws(() => planRetention(history, clock))
  for (const invalid of [
    { now: NaN },
    { now: -1 },
    { graceMs: -1 },
    { graceMs: 0.1 },
    { inUse: 1 },
    { inUse: ['2'] },
    { inUse: [0] },
    { inUse: [3] },
  ])
    assert.throws(() => planRetention(valid, { ...clock, ...invalid }))
})

test('retained files alone serve fresh boot, restart from the patch base and reused fallback bytes', async (t) => {
  const author = createTree()
  t.after(() => author.dispose())
  const history = []
  const inventory = new Map()
  const variant = (capability, value) => ({
    capability,
    data: null,
    assets: [{ id: 'mesh', bytes: new Uint8Array([value]) }],
  })
  for (let i = 1; i <= 3; i++) {
    const build = buildTree(author, [
      { id: 'sky', variants: [variant('clouds@2', i), variant('clouds@1', 0)] },
    ])
    const { head, files } = encodeRelease(build, history.at(-1)?.head, { bootstrap: true })
    for (const [path, bytes] of files) inventory.set(path, bytes)
    if (i > 1) assert.equal(build.added.size, 1)
    history.push({ head, publishedAt: i, objects: [...build.objects.keys()] })
  }
  const plan = planRetention(history, { now: 4, graceMs: 0 })
  const file = (n) => digest(new Uint8Array([n]))
  assert.ok(plan.keep.includes(file(0)))
  assert.ok(plan.keep.includes(file(3)))
  assert.ok(plan.retire.includes(file(1)))
  assert.ok(plan.retire.includes(file(2)))
  assert.ok(plan.keep.includes(history[1].head.snapshot.hash))
  assert.ok(plan.retire.every((hash) => !plan.keep.includes(hash)))
  const latest = history[2].head
  const reads = []
  const read = (hash) => {
    assert.ok(plan.keep.includes(hash))
    reads.push(hash)
    return inventory.get('objects/' + hash)
  }
  const cold = openTreeFeed({ read })
  const restart = openTreeFeed({ read, preferBootstrap: false })
  t.after(() => cold.dispose())
  t.after(() => restart.dispose())
  await cold.update(latest)
  await restart.update(history[1].head)
  await restart.update(latest)
  assert.deepEqual(reads, [latest.bootstrap.hash, latest.patch.from, latest.patch.hash])
  assert.deepEqual(cold.tree.rows(), author.rows())
  assert.deepEqual(restart.tree.rows(), author.rows())
  for (const hash of history[2].objects) assert.equal(digest(read(hash)), hash)
})
