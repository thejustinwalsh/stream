import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from './plan.mjs'
import { projectTree } from './projection.mjs'
import { createTree } from './tree.mjs'
import { buildTree } from './tree-build.mjs'

function replica(t, snapshot) {
  const tree = createTree()
  t.after(() => tree.dispose())
  if (snapshot) assert.equal(tree.receive(snapshot).pending, false)
  return tree
}

const asset = (id, ...bytes) => ({ id, bytes: Uint8Array.from(bytes) })
const variant = (assets = []) => ({ capability: 'surface@1', data: { grip: 1 }, assets })
const feature = (id, patch = {}) => ({ id, variants: [variant()], ...patch })
const play = (tree) =>
  projectTree(tree.rows(), { capabilities: ['surface@1'], now: 5 }).active.map((f) => f.id)

test('canonical builds deduplicate content, isolate input buffers and emit a real empty update on no-op', (t) => {
  const author = replica(t)
  const bytes = Buffer.from([3, 2, 1])
  const key = digest(bytes)
  const deck = { id: 'deck', bytes }
  const flakes = asset('flakes', 3, 2, 1)
  const spec = {
    id: 'race',
    requires: ['sky', 'snow'],
    variants: [{ capability: 'surface@2', data: { a: 1, b: 2 }, assets: [flakes, deck] }, variant([flakes])],
  }
  const first = buildTree(author, [spec, feature('sky'), feature('snow')])
  assert.equal(first.changed, true)
  assert.deepEqual(first.objects, new Map([[key, Uint8Array.from(bytes)]]))
  assert.deepEqual(first.added, first.objects)
  assert.deepEqual(author.rows()[0].variants[0].assets, [
    { id: 'deck', hash: key, size: 3 },
    { id: 'flakes', hash: key, size: 3 },
  ])
  const client = replica(t, first.snapshot)
  assert.deepEqual(play(client), ['sky', 'snow', 'race'])
  const before = client.version()
  const again = buildTree(client, [
    {
      ...spec,
      parent: null,
      available: true,
      start: null,
      requires: ['snow', 'sky'],
      variants: [{ ...spec.variants[0], data: { b: 2, a: 1 }, assets: [deck, flakes] }, variant([flakes])],
    },
    feature('sky'),
    feature('snow'),
  ])
  assert.equal(again.changed, false)
  assert.equal(again.added.size, 0)
  assert.deepEqual(again.objects, first.objects)
  assert.deepEqual(client.version(), before)
  assert.equal(author.receive(again.delta).pending, false)
  assert.deepEqual(author.version(), before)
  bytes.fill(0)
  flakes.bytes.fill(0)
  assert.deepEqual(first.objects.get(key), new Uint8Array([3, 2, 1]))
})

test('a delta reconstructs the checkpoint, and additions reflect all variants of the previous release', (t) => {
  const author = replica(t)
  const old = asset('ice', 1)
  const extra = asset('flakes', 4, 5)
  const build = (value) => buildTree(author, [feature('winter', { variants: [variant(value)] })])
  const one = build([old])
  const two = build([old, extra])
  assert.deepEqual([...two.added.keys()], [digest(extra.bytes)])
  assert.equal(two.objects.size, 2)
  const deltaOnly = replica(t, two.base)
  assert.deepEqual(deltaOnly.rows(), replica(t, one.snapshot).rows())
  assert.equal(deltaOnly.receive(two.delta).pending, false)
  const checkpoint = replica(t, two.snapshot)
  assert.deepEqual(deltaOnly.rows(), checkpoint.rows())
  assert.deepEqual(author.rows(), checkpoint.rows())
  assert.deepEqual(author.version(), checkpoint.version())
  const three = build([extra])
  assert.equal(three.added.size, 0)
  assert.equal(three.objects.size, 1)
  assert.deepEqual([...build([old]).added.keys()], [digest(old.bytes)])
})

test('a descendant outlives its removed ancestors and retains native identity across reparent and reorder', (t) => {
  const author = replica(t)
  const first = buildTree(author, [
    feature('old'),
    feature('inner', { parent: 'old' }),
    feature('track', { parent: 'inner' }),
    feature('leaf', { parent: 'track' }),
    feature('sky'),
  ])
  const editor = replica(t, first.snapshot)
  const previous = editor.version()
  editor.setAvailable('track', false)
  const edit = editor.delta(previous)
  const second = buildTree(author, [
    feature('new'),
    feature('leaf', { parent: 'new' }),
    feature('track', { parent: 'leaf' }),
    feature('sky', { parent: 'new' }),
  ])
  const client = replica(t, first.snapshot)
  client.receive(second.delta)
  assert.deepEqual(play(client), ['new', 'leaf', 'track', 'sky'])
  // A delete + recreate would strand the independent edit on the old node.
  client.receive(edit)
  assert.deepEqual(play(client), ['new', 'leaf', 'sky'])
  assert.deepEqual(play(author), ['new', 'leaf', 'track', 'sky'])
  const empty = buildTree(author, [])
  client.receive(empty.delta)
  assert.deepEqual(client.rows(), [])
})

test('preorder is stable through every sibling permutation on four roots, including child reorders', (t) => {
  const author = replica(t)
  function* permutations(names) {
    if (names.length === 0) yield []
    for (const name of names) {
      for (const rest of permutations(names.filter((n) => n !== name))) yield [name, ...rest]
    }
  }
  for (const names of permutations(['z', 'y', 'a', 'b'])) {
    const specs = names.flatMap((id) =>
      id === 'b'
        ? [feature(id), ...names.map((name) => feature('child-' + name, { parent: id }))]
        : [feature(id)],
    )
    buildTree(author, specs)
    assert.deepEqual(
      play(author),
      specs.map((r) => r.id),
    )
    assert.equal(buildTree(author, specs).changed, false)
  }
})

test('a missing prerequisite can ship early and later be disabled, removed and restored', (t) => {
  const tree = replica(t)
  const dependent = feature('ice', { requires: ['deck'] })
  const sky = { id: 'sky', variants: [{ capability: 'surface@1', data: null }] }
  const release = (...features) => {
    buildTree(tree, [dependent, sky, ...features])
    return play(tree)
  }
  assert.deepEqual(release(), ['sky'])
  assert.deepEqual(release(feature('deck', { available: false })), ['sky'])
  assert.deepEqual(release(feature('deck')), ['sky', 'deck', 'ice'])
  assert.deepEqual(release(), ['sky'])
  assert.deepEqual(release(feature('deck')), ['sky', 'deck', 'ice'])
})

test('compile errors never import a patch or alter the author tree', (t) => {
  const author = replica(t)
  buildTree(author, [feature('keep')])
  const before = author.rows()
  const version = author.version()
  const invalid = [
    [feature('a'), feature('a')],
    [feature('a', { parent: 'absent' })],
    [feature('a'), feature('b'), feature('c', { parent: 'a' })],
    [feature('a', { requires: ['b'] }), feature('b', { parent: 'a' })],
    [feature('a', { start: 4, end: 2 })],
    [feature('a', { variants: [] })],
    [feature('a', { variants: [variant(), variant()] })],
    [feature('a', { variants: [variant([{ id: 'pic', bytes: [1] }])] })],
    [feature('a', { variants: [variant([asset('x'), asset('x')])] })],
    [feature('a', { variants: [variant(), { capability: 'future', data: 1n }] })],
    [feature('a', { require: ['typo'] })],
  ]
  const guard = { ...author, receive: () => assert.fail('No writes during failed build') }
  for (const specs of invalid) {
    assert.throws(
      () => buildTree(guard, specs),
      (error) => error.code !== 'ERR_ASSERTION',
    )
    assert.deepEqual(author.rows(), before)
    assert.deepEqual(author.version(), version)
  }
})
