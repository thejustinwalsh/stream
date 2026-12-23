import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorld } from 'koota/isolated'
import {
  Alongside,
  Asset,
  Impulse,
  NextFrame,
  On,
  Requires,
  Surface,
  Window,
  defineStream,
  required,
  trait,
} from '@automata-pinata/stream'
import {
  asset,
  attach,
  compile,
  feature as raw,
  game,
  impulse,
  merge,
  requires,
  snapshot,
  surface,
} from './index.mjs'

const deck = new URL('./examples/scrolling-series.json', import.meta.url)
const pixels = Uint8Array.of(1, 2, 3)

function features() {
  return {
    race: trait(required()),
    road: trait(),
    boost: trait(),
    ice: trait(),
    player: trait(),
    snow: trait({ color: '' }),
    promo: trait(),
  }
}

function author(roles) {
  const { feature } = defineStream(roles)
  return game(
    feature(roles.race, Window({ start: 0, end: 100 }), Requires(roles.boost), Requires(roles.ice)),
    feature(roles.road, Asset({ id: 'deck', source: deck })),
    feature(roles.boost, Impulse({ amount: 75 })),
    feature(roles.ice, Requires(roles.road), Surface({ keepPercent: 90 })),
    feature(roles.snow, Alongside(roles.race), On(roles.player), Asset({ id: 'flake', source: pixels })),
    feature(roles.promo, NextFrame, Window({ start: 10 })),
  )
}

test('native Koota declarations reproduce the data-only graph across author and storage orders', async () => {
  const left = features()
  const right = Object.fromEntries(Object.entries(features()).reverse())
  assert.notEqual(left.road.id, right.road.id)
  const a = author(left)
  const b = author(right)
  const plain = game(
    raw('race', { start: 0, end: 100 }, requires('boost'), requires('ice')),
    raw('road', asset('deck', deck)),
    raw('boost', impulse(75)),
    raw('ice', requires('road'), surface(90)),
    raw(
      'snow',
      { activate: 'nextFrame', alongside: 'race' },
      attach('player', 'snow'),
      asset('flake', pixels),
    ),
    raw('promo', { activate: 'nextFrame', start: 10 }),
  )
  assert.deepEqual(a, plain)
  assert.deepEqual(b, plain)
  const first = await snapshot(a.slice(0, 3))
  const second = await snapshot(b.slice(3))
  const { plan } = await compile(plain)
  assert.deepEqual(merge([first, second]).plan, plan)
  assert.deepEqual(merge([second, first]).plan, plan)
})

test('the same tuples are usable in a world and compile outside it with no world identity', () => {
  const roles = features()
  const { feature } = defineStream(roles)
  const dependency = Requires(roles.road)
  const effect = On(roles.player)
  const owner = Alongside(roles.race)
  const change = Impulse({ amount: 75 })
  for (let i = 0; i < 2; ++i) {
    const world = createWorld()
    try {
      if (i) world.spawn(roles.player)
      const entity = world.spawn(dependency, effect, owner, change, NextFrame)
      assert.equal(world.get(entity, Requires), roles.road)
      assert.equal(world.get(entity, On), roles.player)
      assert.equal(world.get(entity, Alongside), roles.race)
      assert.equal(world.get(entity, Impulse).amount, 75)
      assert.ok(world.has(entity, NextFrame))
      assert.deepEqual(feature(roles.race, dependency, change), raw('race', requires('road'), impulse(75)))
      assert.deepEqual(
        feature(roles.snow, effect),
        raw('snow', { activate: 'nextFrame' }, attach('player', 'snow')),
      )
      assert.deepEqual(
        feature(roles.promo, owner),
        raw('promo', { activate: 'nextFrame', alongside: 'race' }),
      )
    } finally {
      world.destroy()
    }
  }
})

test('stable keys are local to each registry, and unknown references or aliases fail', () => {
  const roles = features()
  const { feature } = defineStream(roles)
  const other = defineStream({ course: roles.race })
  assert.equal(feature(roles.race).id, 'race')
  assert.equal(other.feature(roles.race).id, 'course')
  assert.throws(() => defineStream({ ...roles, course: roles.race }))
  assert.throws(() => defineStream({ 'no spaces': roles.race }))
  assert.throws(() => defineStream({ course: () => null }))
  assert.throws(() => feature(trait()), /Unregistered/)
  for (const ref of [Requires, On, Alongside]) {
    assert.throws(() => feature(roles.snow, ref(trait())), /Unregistered/)
    assert.throws(() => feature(roles.snow, ref('race')), /Unregistered/)
  }
})

test('a Stream owns its immutable trait identities independently of allocation order and scope', () => {
  const Race = trait()
  const Player = trait()
  const bindings = { Race, Player }
  const stream = defineStream(bindings)
  const alt = defineStream({ Player, Race }, { scope: 'alt' })
  bindings.Race = trait()
  assert.equal(stream.Race, Race)
  assert.equal(stream.id(Race), 'Race')
  assert.equal(alt.id(Race), 'alt.Race')
  assert.equal(alt.traits['alt.Player'], Player)
  assert.deepEqual(alt.ids, { Player: 'alt.Player', Race: 'alt.Race' })
  assert.ok(Object.isFrozen(alt) && Object.isFrozen(alt.traits) && Object.isFrozen(alt.ids))
  assert.throws(() => stream.id(bindings.Race), /Unregistered/)
  assert.deepEqual(stream.feature(stream.Race, Requires(stream.Player)), raw('Race', requires('Player')))
  const pins = { Race: 'mode.race' }
  const renamed = defineStream({ Race, Player }, { ids: pins })
  pins.Race = 'other'
  assert.equal(renamed.id(Race), 'mode.race')
  assert.equal(renamed.ids.Player, 'Player')
  assert.equal(renamed.feature(Race).id, defineStream({ 'mode.race': Race }).feature(Race).id)
})

test('registry conflicts and stale identity pins fail at declaration', () => {
  const Race = trait()
  const Player = trait()
  for (const key of ['connect', 'feature', 'traits', 'id', 'ids', 'then', 'constructor', 'prototype'])
    assert.throws(() => defineStream({ [key]: Race }), /Reserved Stream member/)
  assert.throws(() => defineStream({ Race }, { ids: { Other: 'race' } }), /Unknown Stream trait/)
  assert.throws(() => defineStream({ Race }, { scope: 'no spaces' }), /Invalid Stream identifier/)
  assert.throws(() => defineStream({ Race }, { scope: 's'.repeat(127) }), /Invalid Stream identifier/)
  assert.throws(() => defineStream({ Race }, { ids: { Race: '' } }), /Invalid Stream identifier/)
  assert.throws(() => defineStream({ Race }, { ids: [] }), /plain Stream binding record/)
  assert.throws(() => defineStream({ Race }, { id: { Race: 'new' } }), /Unknown Stream identity option/)
  assert.throws(() => defineStream({ Race }, { kebab: ['Race'] }), /lower-case Stream scopes/)
  assert.throws(() => defineStream({ Race, race: Player }, { kebab: [] }), /Duplicate Stream identifier/)
  assert.throws(
    () => defineStream({ Race, Player }, { scope: 's', ids: { Player: 's.Race' } }),
    /Duplicate Stream identifier/,
  )
})

test('malformed inputs cannot silently lower into trusted declarations', () => {
  const roles = features()
  const { feature } = defineStream(roles)
  for (const invalid of [
    Requires,
    NextFrame(),
    On(roles.race),
    roles.road(),
    [Window, {}, 3],
    Window({}),
    Window({ start: '1' }),
    Window({ start: 5, end: 5 }),
    Window({ start: 5, expired: true }),
    Asset({ source: pixels }),
    Asset({ id: 'flake', source: 'file' }),
    Asset({ id: 'flake', source: new URL('https://example.invalid/') }),
    Impulse({ amount: -2 }),
    Impulse({ amount: 1, apply: () => {} }),
    Surface({ keepPercent: 101 }),
  ])
    assert.throws(() => feature(roles.race, invalid))
  for (const duplicate of [Window({ start: 1 }), On(roles.player), Alongside(roles.race), NextFrame])
    assert.throws(() => feature(roles.snow, duplicate, duplicate), /duplicate/)
})
