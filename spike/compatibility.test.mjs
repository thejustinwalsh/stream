import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCompatibility } from './compatibility.mjs'
import { projectTree } from './projection.mjs'
import { buildTree } from './tree-build.mjs'
import { createTree } from './tree.mjs'

const old = { id: 'ios-1', role: 'client', capabilities: ['add.v1'] }
const modern = { id: 'web-2', role: 'client', capabilities: ['mul.v2', 'add.v1'] }
const server = { id: 'room-2', role: 'server', capabilities: ['mul.v2', 'add.v1'] }
const legacy = { id: 'room-1', role: 'server', capabilities: ['add.v1'] }
const channel = 'ranked'
const policy = {
  at: 10,
  profiles: [old, modern, server],
  requirements: [{ channel }],
}
const row = (id, ops = ['add.v1'], patch = {}) => ({
  id,
  parent: null,
  requires: [],
  available: true,
  variants: ops.map((capability) => ({ capability, data: 1, assets: [] })),
  ...patch,
})
const next = row('next', ['mul.v2'], { channel })
const shared = row('shared', ['add.v1'], { channel })
const ok = { ok: true, issues: [] }

test('authored alternatives admit both runtimes without requiring optional effects or a shared first choice', () => {
  const rows = [next, shared, row('sparks', ['fx.v3'], { parent: 'shared' })]
  const original = structuredClone(rows)
  assert.deepEqual(checkCompatibility(rows, policy), ok)
  assert.deepEqual(rows, original)
  assert.deepEqual(
    checkCompatibility([{ ...next, variants: [...next.variants, ...shared.variants] }], policy),
    ok,
  )
  // Removing the currently authorized fallback leaves no operation for the older client.
  assert.deepEqual(checkCompatibility([next], policy), {
    ok: false,
    issues: [
      {
        at: 10,
        requirement: 0,
        channel,
        profiles: [old.id],
        role: 'client',
        reason: 'upgrade',
        blocked: [{ id: 'next', reason: 'unsupported' }],
        missingCapabilities: ['mul.v2'],
      },
    ],
  })
})

test('the required server upgrade is traced through a structural parent and an explicit prerequisite', () => {
  const rows = [
    row('engine', ['mul.v2']),
    row('sector', undefined, { parent: 'engine' }),
    row('road', undefined, { requires: ['sector'] }),
    shared,
  ]
  const report = checkCompatibility(rows, {
    at: 10,
    profiles: [legacy, modern],
    requirements: [{ channel, roots: ['road'], start: 99 }],
  })
  assert.deepEqual(report.issues, [
    {
      at: 99,
      requirement: 0,
      root: 'road',
      reason: 'upgrade',
      profiles: [legacy.id],
      role: 'server',
      missingCapabilities: ['mul.v2'],
      blocked: [{ id: 'engine', reason: 'unsupported' }],
    },
  ])
})

test('a mixed lobby can lack any common variant while every profile succeeds alone', () => {
  const profiles = [old, { ...modern, capabilities: ['mul.v2'] }, server]
  for (const rows of [[next, shared], [{ ...next, variants: [...next.variants, ...shared.variants] }]]) {
    for (const profile of profiles)
      assert.deepEqual(checkCompatibility(rows, { ...policy, profiles: [profile] }), ok)
    const result = checkCompatibility(rows, { ...policy, profiles })
    assert.equal(result.ok, false)
    assert.equal(result.issues.length, 1)
    const [issue] = result.issues
    assert.equal(issue.reason, 'no-common-world')
    assert.equal(issue.role, undefined)
    assert.deepEqual(
      issue.profiles,
      profiles.map((p) => p.id),
    )
    assert.deepEqual(issue.missingCapabilities, ['add.v1', 'mul.v2'])
  }
})

test('schedule gaps and withdrawn or missing dependencies never produce a mandatory upgrade', () => {
  const checks = [
    { rows: [], id: 'ranked', reason: 'missing' },
    { rows: [{ ...next, end: 10 }], id: 'next', reason: 'expired' },
    { rows: [{ ...next, start: 20 }], id: 'next', reason: 'scheduled' },
    { rows: [{ ...next, available: false }], id: 'next', reason: 'unavailable' },
    { rows: [{ ...next, requires: ['gone'] }], id: 'gone', reason: 'missing' },
    {
      rows: [row('link', undefined, { available: false }), { ...next, parent: 'link' }],
      id: 'link',
      reason: 'unavailable',
    },
    { rows: [{ ...next, requires: ['next'] }], id: 'next', reason: 'cycle' },
    { rows: [next, next], id: 'next', reason: 'duplicate' },
  ]
  for (const { rows, id, reason } of checks) {
    const result = checkCompatibility(rows, { ...policy, requirements: [{ channel, end: 20 }] })
    assert.deepEqual(result.issues, [
      {
        at: 10,
        requirement: 0,
        channel,
        profiles: [old.id, modern.id, server.id],
        reason: 'content',
        missingCapabilities: [],
        blocked: [{ id, reason }],
      },
    ])
  }
})

test('a one-millisecond lapse at a nested dependency end is caught exactly, and abutting windows pass', () => {
  const until = row('supply', undefined, { end: 101 })
  const oldRoad = { ...shared, requires: ['supply'] }
  const replacement = row('replacement', ['add.v1'], { channel, start: 102 })
  const rows = [replacement, oldRoad, until]
  assert.deepEqual(
    checkCompatibility(rows, policy).issues.map(({ at, reason }) => [at, reason]),
    [[101, 'content']],
  )
  assert.deepEqual(checkCompatibility([{ ...replacement, start: 101 }, oldRoad, until], policy), ok)
  assert.deepEqual(checkCompatibility(rows, { ...policy, requirements: [{ channel, end: 101 }] }), ok)
  assert.deepEqual(checkCompatibility(rows, { ...policy, at: 102 }), ok)
  const failure = checkCompatibility([next, ...rows], policy)
  assert.deepEqual(
    failure.issues.map(({ at, reason }) => [at, reason]),
    [[101, 'upgrade']],
  )
})

test('all activation edges are checked, and each cause reports only its earliest time', () => {
  const rows = [
    next,
    { ...shared, end: 12 },
    row('event', ['add.v1'], { channel, start: 14, end: 15 }),
    row('unrelated', ['mul.v2'], { start: 13, end: 16 }),
  ]
  const result = checkCompatibility(rows, {
    ...policy,
    profiles: [legacy, old, modern],
    requirements: [
      { channel, start: 0, end: 10 },
      { channel, start: 0 },
      { roots: ['never'], start: 20, end: 22 },
    ],
  })
  assert.deepEqual(
    result.issues.map(({ at, role, reason, requirement }) => [at, role, reason, requirement]),
    [
      [12, 'server', 'upgrade', 1],
      [12, 'client', 'upgrade', 1],
      [20, undefined, 'content', 2],
    ],
  )
})

test('edge-only coverage agrees with an independent millisecond sweep of mixed and individual projections', () => {
  const profiles = [
    { ...old, capabilities: ['add.v1', 'shared.v1'] },
    { ...modern, capabilities: ['mul.v2', 'shared.v1'] },
    { ...server, capabilities: ['add.v1', 'mul.v2', 'shared.v1'] },
  ]
  const capabilities = [...profiles.map((p) => p.capabilities), ['shared.v1']]
  const failures = new Set()
  for (let start = 10; start < 16; start++) {
    for (let end = 11; end < 17; end++) {
      const rows = [
        next,
        shared,
        row('replacement', ['shared.v1'], { channel, start }),
        row('fallback', ['shared.v1'], { channel, end }),
        row('optional', ['other.v9'], { end: 14 }),
      ]
      const result = checkCompatibility(rows, { at: 10, requirements: [{ channel, end: 16 }], profiles })
      const first = []
      for (let now = 10; now < 16; now++) {
        if (
          capabilities.some(
            (ops) =>
              !projectTree(rows, { capabilities: ops, now }).active.some(
                (node) => rows.find((r) => r.id === node.id).channel === channel,
              ),
          )
        )
          first.push(now)
      }
      assert.equal(result.ok, !first.length)
      assert.equal(result.issues[0]?.at, first[0])
      failures.add(first[0])
    }
  }
  assert.deepEqual(failures, new Set([undefined, 11, 12, 13, 14]))
})

test('invalid policy inputs do not pass silently', () => {
  for (const patch of [
    { at: 10.5 },
    { profiles: [] },
    { profiles: [old, old] },
    { profiles: [{ ...old, role: 'editor' }] },
    { profiles: [{ ...old, capabilities: ['bad op'] }] },
    { requirements: [] },
    { requirements: [{}] },
    { requirements: [{ roots: [''] }] },
    { requirements: [{ channel: 'bad channel' }] },
    { requirements: [{ channel, start: 2, end: 2 }] },
    { requirements: [{ channel, end: NaN }] },
  ])
    assert.throws(() => checkCompatibility([shared], { ...policy, ...patch }))
})

test('a scheduled incompatibility blocks publication before the author replica is edited', (t) => {
  const tree = createTree()
  t.after(() => tree.dispose())
  buildTree(tree, [next, shared], policy)
  const version = tree.version()
  const live = tree.rows()
  const proposed = [next, { ...shared, end: 50 }]
  assert.throws(
    () => buildTree(tree, proposed, policy),
    (error) => {
      assert.deepEqual(error.report, checkCompatibility(proposed, policy))
      assert.equal(error.report.issues[0].at, 50)
      return true
    },
  )
  assert.deepEqual(tree.version(), version)
  assert.deepEqual(tree.rows(), live)
  const published = buildTree(tree, proposed, { ...policy, requirements: [{ channel, end: 50 }] })
  assert.equal(published.changed, true)
})
