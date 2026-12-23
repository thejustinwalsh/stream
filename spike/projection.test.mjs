import assert from 'node:assert/strict'
import test from 'node:test'
import { projectTree } from './projection.mjs'

const legacy = { capabilities: ['surface@1'], now: 100 }
const modern = { capabilities: new Set(['surface@1', 'surface@2']), now: 100 }
const base = { capability: 'surface@1', assets: [], data: { grip: 1 } }
const frost = { capability: 'surface@2', assets: [], data: { grip: 0.8, sparkles: true } }
const file = { id: 'ice', hash: 'b'.repeat(64), size: 24 }
const row = (id, options = {}) => ({
  id,
  parent: null,
  available: true,
  requires: [],
  variants: [base],
  ...options,
})
const ids = (result) => result.active.map((feature) => feature.id)
const reasons = (result) => Object.fromEntries(result.blocked.map(({ id, reason }) => [id, reason]))
const revisions = (result) => Object.fromEntries(result.active.map(({ id, revision }) => [id, revision]))

test('a legacy host never reads assets or payloads for unknown operations', () => {
  let probes = 0
  const future = {
    capability: 'surface@3',
    get assets() {
      probes++
      throw new Error('Unknown encoding')
    },
    get data() {
      probes++
      throw new Error('Unknown schema')
    },
  }
  const normal = projectTree([row('road')], legacy)
  const rows = [
    row('road', { variants: [future, frost, base] }),
    row('snow', { variants: [future] }),
    row('drifts', { parent: 'snow' }),
  ]
  const old = projectTree(rows, legacy)
  const current = projectTree(rows, modern)
  assert.equal(probes, 0)
  assert.deepEqual(ids(old), ['road'])
  assert.equal(old.active[0].index, 2)
  assert.equal(old.active[0].capability, 'surface@1')
  assert.equal(old.revision, normal.revision)
  assert.deepEqual(reasons(old), { snow: 'unsupported', drifts: 'dependency' })
  assert.equal(current.active[0].index, 1)
  assert.equal(current.active[0].capability, 'surface@2')
  assert.notEqual(current.revision, normal.revision)
})

test('all release orders, revocation, deletion and restoration converge on one ordered projection', () => {
  const rows = [
    row('bridge', { requires: ['pillars'] }),
    row('deck', { parent: 'bridge', requires: ['bridge'] }),
    row('pillars', { requires: ['piers'] }),
    row('piers'),
    row('sky'),
  ]
  const complete = projectTree(rows, legacy)
  assert.deepEqual(ids(complete), ['piers', 'pillars', 'bridge', 'deck', 'sky'])
  const sky = revisions(complete).sky
  for (const order of ['012', '021', '102', '120', '201', '210']) {
    const published = new Set(['deck', 'sky'])
    for (const offset of order) {
      published.add(['bridge', 'pillars', 'piers'][offset])
      const partial = rows.map((r) => ({ ...r, available: published.has(r.id) }))
      const projected = projectTree(partial, legacy)
      assert.equal(revisions(projected).sky, sky)
      if (published.size === rows.length) assert.deepEqual(projected, complete)
      else assert.ok(!ids(projected).includes('deck'))
    }
  }
  const removed = projectTree(
    rows.filter((r) => r.id !== 'piers'),
    legacy,
  )
  assert.deepEqual(ids(removed), ['sky'])
  assert.deepEqual(reasons(removed), { bridge: 'dependency', deck: 'dependency', pillars: 'missing' })
  const suspended = projectTree(
    rows.map((r) => ({ ...r, available: r.id !== 'piers' })),
    legacy,
  )
  assert.deepEqual(reasons(suspended), {
    bridge: 'dependency',
    deck: 'dependency',
    pillars: 'dependency',
    piers: 'unavailable',
  })
  assert.equal(suspended.revision, removed.revision)
  assert.deepEqual(projectTree(rows, legacy), complete)
})

test('a dependency revision invalidates descendants, independent revisions survive reorder and unrelated edits', () => {
  const world = row('world', { variants: [{ ...base, assets: [file] }] })
  const track = row('track', { parent: 'world' })
  const bonus = row('bonus', { requires: ['track'] })
  const sky = row('sky')
  const normal = projectTree([world, track, bonus, sky], legacy)
  const shuffled = projectTree([sky, world, track, bonus], legacy)
  assert.notEqual(normal.revision, shuffled.revision)
  assert.deepEqual(revisions(normal), revisions(shuffled))
  const patch = row('world', { variants: [{ ...base, assets: [{ ...file, hash: 'a'.repeat(64) }] }] })
  const updated = projectTree([patch, track, bonus, sky], legacy)
  for (const id of ['world', 'track', 'bonus']) assert.notEqual(revisions(normal)[id], revisions(updated)[id])
  assert.equal(revisions(normal).sky, revisions(updated).sky)
})

test('UTC windows open inclusively and close exclusively without a graph edit', () => {
  const rows = [row('sky'), row('ice', { start: 101, end: 103 }), row('snow', { parent: 'ice', end: 104 })]
  const at = (now) => projectTree(rows, { ...legacy, now })
  assert.deepEqual(reasons(at(100)), { ice: 'scheduled', snow: 'dependency' })
  assert.equal(at(100).nextChange, 101)
  assert.deepEqual(ids(at(101)), ['sky', 'ice', 'snow'])
  assert.equal(at(101).nextChange, 103)
  assert.deepEqual(reasons(at(103)), { ice: 'expired', snow: 'dependency' })
  assert.deepEqual(reasons(at(104)), { ice: 'expired', snow: 'expired' })
  assert.equal(at(104).nextChange, null)
  assert.equal(at(104).revision, at(100).revision)
})

test('ambiguous definitions block both structural children and cross-tree references', () => {
  const rows = [
    row('ice'),
    row('snow', { parent: 'ice' }),
    row('ice', { available: false }),
    row('sky'),
    row('wind', { requires: ['ice'] }),
    row('drifts', { requires: ['wind', 'sky'] }),
  ]
  for (const order of [rows, [...rows].reverse()]) {
    const result = projectTree(order, legacy)
    assert.deepEqual(ids(result), ['sky'])
    assert.deepEqual(reasons(result), {
      ice: 'duplicate',
      snow: 'dependency',
      wind: 'dependency',
      drifts: 'dependency',
    })
  }
})

test('selected bytes, prerequisites and object keys are normalized without mutating inputs', () => {
  const other = { ...file, id: 'dust' }
  const a = { ...base, assets: [file, other], data: { z: null, a: [1, 2, { b: true }] } }
  const b = { ...base, assets: [other, file], data: { a: [1, 2, { b: true }], z: null } }
  const graph = (v, requires) => [row('z'), row('a'), row('sky', { requires, variants: [v] })]
  const input = graph(a, ['z', 'a'])
  const snapshot = structuredClone(input)
  const expected = projectTree(input, legacy)
  assert.deepEqual(expected, projectTree(graph(b, ['a', 'z']), legacy))
  assert.deepEqual(input, snapshot)
  a.data.a[2].b = false
  assert.equal(expected.active.at(-1).data.a[2].b, true)
  assert.notEqual(projectTree(input, legacy).revision, expected.revision)
})

test('invalid envelopes and supported payloads fail closed without fallback or poisoning a sibling', () => {
  const badFiles = [
    [{ ...file, hash: '123' }],
    [{ ...file, size: -1 }],
    [{ ...file, id: '../ice' }],
    [file, file],
    [file, { ...file, id: 'other', size: 1 }],
  ]
  const invalid = [
    { parent: 2 },
    { available: 1 },
    { variants: [] },
    { requires: ['sky', 'sky'] },
    { requires: ['../sky'] },
    { start: 1, end: 1 },
    { start: 0.5 },
    { end: 8.65e15 },
    { variants: [{ ...base, capability: '' }] },
    ...badFiles.map((assets) => ({ variants: [{ ...frost, assets }, base] })),
    ...[undefined, Infinity, new Date(0), [1n], { value: NaN }].map((data) => ({
      variants: [{ ...frost, data }, base],
    })),
  ]
  for (const patch of invalid) {
    const result = projectTree([row('ice', patch), row('sky'), row('snow', { parent: 'ice' })], modern)
    assert.deepEqual(ids(result), ['sky'])
    assert.deepEqual(reasons(result), { ice: 'invalid', snow: 'dependency' })
  }
  assert.deepEqual(reasons(projectTree([row('../bad')], legacy)), { '../bad': 'invalid' })
  assert.throws(() => projectTree([], { ...modern, now: NaN }), TypeError)
  assert.throws(() => projectTree([], { ...modern, capabilities: 'surface@1' }), TypeError)
})

test('all 4,096 directed graphs on four distinct nodes agree with an independent reachability oracle', () => {
  const names = ['z', 'x', 'd', 'c']
  for (let mask = 0; mask < 4096; mask++) {
    let edge = 0
    const rows = names.map((id) =>
      row(id, {
        requires: names.filter((other) => other !== id && mask & (1 << edge++)),
      }),
    )
    const reach = new Map(rows.map((r) => [r.id, new Set(r.requires)]))
    for (const connections of reach.values()) {
      for (const dep of connections) for (const ref of reach.get(dep)) connections.add(ref)
    }
    const cycles = new Set(names.filter((id) => reach.get(id).has(id)))
    const blocked = {}
    const expected = []
    for (const id of names) {
      if (cycles.has(id)) blocked[id] = 'cycle'
      else if ([...reach.get(id)].some((dep) => cycles.has(dep))) blocked[id] = 'dependency'
    }
    for (;;) {
      const next = names.find(
        (id) => !expected.includes(id) && [...reach.get(id)].every((dep) => expected.includes(dep)),
      )
      if (!next) break
      expected.push(next)
    }
    const result = projectTree(rows, legacy)
    assert.deepEqual(ids(result), expected, 'order mask ' + mask)
    assert.deepEqual(reasons(result), blocked, 'blocked mask ' + mask)
  }
  assert.deepEqual(reasons(projectTree([row('self', { parent: 'self' })], legacy)), { self: 'cycle' })
})
