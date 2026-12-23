import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  asset,
  attach,
  compile,
  digest,
  feature,
  game,
  impulse,
  merge,
  requires,
  select,
  snapshot,
  surface,
  tick,
  verifyPlan,
} from './index.mjs'

const boost = feature('boost', impulse(75))
const ice = feature('ice', surface(90))
const cosmetic = (id, trait) => feature(id, { activate: 'nextFrame' }, attach('Player', trait))
const snow = cosmetic('snow', 'SnowTrail')
const bytes = Uint8Array.of(42)

test('one heat root includes optional frames in the release but never in its required activation unit', async () => {
  const road = feature('road', asset('deck', bytes))
  const holiday = feature('holiday', requires('road'), surface(90))
  const score = feature('score', { activate: 'nextFrame' }, asset('song', Uint8Array.of(1)))
  const audio = feature('audio', { activate: 'nextFrame', alongside: 'holiday' }, requires('score'))
  const lights = feature('lights', { activate: 'nextFrame', alongside: 'holiday' }, attach('Player', 'Glow'))
  const roots = ['holiday']
  const entries = game(holiday, road, lights, audio, score, snow, boost)
  const { plan, blobs } = await compile(entries, { roots })
  assert.ok(verifyPlan(plan))
  assert.equal(blobs.size, 2)
  assert.deepEqual(plan.groups.map((g) => g.id).sort(), ['audio', 'holiday', 'lights', 'road', 'score'])
  assert.equal(plan.groups.find((g) => g.id === 'audio').alongside, 'holiday')
  const a = await snapshot(game(road, holiday))
  const b = await snapshot(game(lights, audio, score, snow, boost))
  for (const pair of [
    [a, b],
    [b, a],
  ])
    assert.deepEqual(merge(pair, { roots }).plan, plan)
  const heat = select(plan, roots)
  assert.deepEqual(heat, (await compile(game(road, holiday))).plan)
  assert.equal(heat.simDigest, plan.simDigest)
  const frame = select(plan, ['audio'])
  assert.ok(verifyPlan(frame))
  assert.deepEqual(
    frame.groups.map((g) => g.id),
    ['score', 'audio'],
  )
  assert.equal(frame.groups[1].alongside, undefined)
  assert.equal(tick(1500, heat), 1350)
  assert.equal(tick(1500, frame), 1500)
  await assert.rejects(compile(entries, { roots: ['audio'] }), /select via companion owner holiday/)
})

test('companion constraints reject broken associations and check both full dependency windows', async () => {
  const owner = feature('holiday', { start: 0, end: 80 }, requires('track'))
  const track = feature('track', { end: 50 })
  const companion = feature('snow', { activate: 'nextFrame', alongside: 'holiday' }, requires('flake'))
  const flake = (start) => feature('flake', { activate: 'nextFrame', start })
  const base = game(owner, track, companion, flake(49))
  assert.ok(verifyPlan((await compile(base)).plan))
  await assert.rejects(compile(game(owner, track, companion, flake(50))), /no common activation window/)
  await assert.rejects(compile(game(companion, flake(49))), /nextHeat companion owner holiday/)
  await assert.rejects(
    compile(game(owner, track, feature('ice', { alongside: 'holiday' }))),
    /requires nextFrame/,
  )
  const chain = feature('chain', { activate: 'nextFrame', alongside: 'snow' })
  await assert.rejects(compile(game(chain, base), { roots: ['holiday'] }), /nextHeat companion owner snow/)
  await assert.rejects(
    compile(game(base, feature('other', requires('snow')))),
    /cannot require optional companion/,
  )
  await assert.rejects(
    compile(game(base, feature('frame', { activate: 'nextFrame' }, requires('snow')))),
    /cannot require optional companion/,
  )
})

test('UTC availability windows survive offline merge and participate in plan identity', async () => {
  const winter = (end) => feature('winter', { start: 0, end }, requires('road'), surface(80))
  const road = feature('road', { end: 500 }, asset('track', bytes))
  const trail = feature('trail', { start: -1, activate: 'nextFrame' }, attach('Player', 'Trail'))
  const world = game(road, winter(900), trail, boost)
  const { plan } = await compile(world)
  assert.ok(verifyPlan(plan))
  const { plan: combined } = merge([
    await snapshot(game(winter(900))),
    await snapshot(game(road, trail, boost)),
  ])
  assert.deepEqual(plan, combined)
  assert.deepEqual(
    plan.groups.map((g) => [g.id, g.start, g.end]),
    [
      ['boost', null, null],
      ['road', null, 500],
      ['trail', -1, null],
      ['winter', 0, 900],
    ],
  )
  const cut = select(plan, ['winter'])
  assert.deepEqual(cut, (await compile(world, { roots: ['winter'] })).plan)
  assert.deepEqual(
    cut.groups.map((g) => g.id),
    ['road', 'winter'],
  )
  assert.equal(tick(1000, cut), 800)
  assert.equal(select(plan, []).groups.length, 0)
  assert.throws(() => select(plan, ['invalid']), /Missing dependency/)
  const adjusted = (await compile(game(road, winter(901)))).plan
  assert.notEqual(cut.revision, adjusted.revision)
  assert.notEqual(cut.simDigest, adjusted.simDigest)
  assert.notEqual(cut.groups[1].revision, adjusted.groups[1].revision)
  assert.equal(cut.groups[0].revision, adjusted.groups[0].revision)
})

test('reject malformed dates, nonpositive windows and tampered plans', async () => {
  await assert.rejects(
    compile(
      game(
        feature('season', requires('track'), requires('permit')),
        feature('track', { start: 10 }),
        feature('permit', { end: 10 }),
      ),
    ),
    /season: no common activation window/,
  )
  for (const options of [
    { start: '0' },
    { end: 0.1 },
    { start: NaN },
    { end: Infinity },
    { start: -8.64e15 - 1 },
    { end: 8.64e15 + 1 },
    { start: 0, end: 0 },
    { start: 5, end: -10 },
  ]) {
    await assert.rejects(compile(game(feature('bad', options))), /window|precede/)
  }
  const { plan } = await compile(game(feature('limit', { start: -8.64e15, end: 8.64e15 })))
  assert.ok(verifyPlan(plan))
  plan.groups[0].start = 1.1
  assert.equal(verifyPlan(plan), false)
  assert.throws(() => select(plan, ['limit']), /window/)
})

test('two offline authors converge and a replay is idempotent', async () => {
  const left = await snapshot(game(ice, snow))
  const right = await snapshot(game(boost))
  const a = merge([left, right]).plan
  const b = merge([right, left, right]).plan
  assert.deepEqual(a, b)
  const { plan } = await compile(game(snow, boost, ice))
  assert.deepEqual(a, plan)
  const { revision, ...payload } = plan
  assert.equal(revision, digest(JSON.stringify(payload)))
  assert.equal(tick(1500, plan), 1417)
  assert.equal(tick(1590, plan), 1440)
  assert.ok(verifyPlan(JSON.parse(JSON.stringify(plan))))
})

test('the host reduces speed once, independent cosmetics stay out of simulation identity', async () => {
  const effects = game(boost, ice, feature('turbo', surface(80), impulse(5)))
  const a = (await compile(effects)).plan
  const b = (await compile(game(snow, effects))).plan
  assert.equal(tick(1500, a), 1264)
  assert.equal(a.simDigest, b.simDigest)
  assert.notEqual(a.revision, b.revision)
  const c = (await compile(game(ice, snow))).plan
  assert.equal(tick(1500, c), 1350)
  assert.notEqual(c.simDigest, b.simDigest)
})

test('selecting a closure has a reproducible plan regardless of explicit roots', async () => {
  const entries = game(
    feature('b', requires('z')),
    feature('c', requires('a')),
    feature('z', asset('deck', bytes)),
    feature('a', asset('same', bytes)),
    feature('unused', asset('spare', Uint8Array.of(99))),
  )
  const out = await compile(entries, { roots: ['b', 'c'] })
  const redundant = await compile(entries.toReversed(), { roots: ['c', 'a', 'b'] })
  assert.deepEqual(out.plan, redundant.plan)
  assert.ok(verifyPlan(out.plan))
  assert.deepEqual(
    out.plan.groups.map((g) => g.id),
    ['a', 'z', 'b', 'c'],
  )
  assert.deepEqual([...out.blobs.keys()], [digest(bytes)])
  const changed = await compile(game(entries.slice(0, 3), feature('a', asset('same', Uint8Array.of(0)))))
  assert.notEqual(out.plan.groups.at(-1).revision, changed.plan.groups.at(-1).revision)
  assert.equal(out.plan.groups[2].revision, changed.plan.groups[2].revision)
})

test('incomplete dependencies wait for authoring snapshots, divergent claims fail', async () => {
  const a = await snapshot(game(feature('winter', requires('ice'))))
  assert.throws(() => merge([a]), /Missing dependency: winter -> ice/)
  const b = await snapshot(game(ice))
  assert.ok(verifyPlan(merge([a, b]).plan))
  const other = await snapshot(game(feature('ice', surface(80))))
  for (const pair of [
    [other, b],
    [b, other],
  ])
    assert.throws(() => merge(pair), /Conflicting definitions of ice/)
  await assert.rejects(compile(game(ice, ice)), /Duplicate feature/)
  await assert.rejects(
    compile(game(feature('a', requires('b')), feature('b', requires('a')))),
    /cycle: a -> b -> a/,
  )
  await assert.rejects(compile(game(feature('a', requires('snow')), snow)), /mixed activation/)
  await assert.rejects(compile(game(snow, cosmetic('other', 'SnowTrail'))), /Conflicting owners.*other, snow/)
})

test('unsupported declarations fail closed and tampered plans fail verification', async () => {
  for (const arg of [{}, { run: () => 0 }, { activate: 'nextFrame', effect: true }, false, 'slow']) {
    assert.throws(() => feature('bad', arg), /Unknown options/)
  }
  await assert.rejects(
    compile(game(feature('bad', { activate: 'nextFrame' }, impulse(1)))),
    /requires nextHeat/,
  )
  await assert.rejects(compile(game(feature('bad', { kind: 'setSpeed' }))), /unsupported system/)
  await assert.rejects(compile(game(feature('bad', surface(101)))), /Expected integer/)
  await assert.rejects(
    compile(game(feature('bad', { ...surface(90), run: () => 0 }))),
    /invalid system options/,
  )
  const { plan } = await compile(game(ice))
  assert.equal(verifyPlan({ ...plan, revision: 'wrong' }), false)
  plan.groups[0].systems[0].keepPercent = 88
  assert.equal(verifyPlan(plan), false)
})
