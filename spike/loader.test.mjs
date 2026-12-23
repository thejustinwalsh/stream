import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { asset, compile, feature, game, requires } from './index.mjs'
import { loader } from './loader.mjs'

const file = (id, data = id) => asset(id, Buffer.from(data))
const road = (name) => feature('road', file('deck', name), file('collider', 'solid-' + name))
const snow = (color) => feature('snow', { activate: 'nextFrame', alongside: 'road' }, file('texture', color))
async function release(...features) {
  const { plan, blobs } = await compile(game(...features))
  const reads = []
  return {
    plan,
    blobs,
    reads,
    read(hash) {
      reads.push(hash)
      return blobs.get(hash)
    },
  }
}

test('one root follows new transitive assets with no caller change or unrelated reads', async (t) => {
  const first = await release(road('A'), feature('other', file('unused')))
  const second = await release(
    feature('road', file('deck', 'A'), requires('bridge')),
    feature('bridge', requires('support'), file('bridge')),
    feature('support', file('pillars')),
    feature('other', file('unused')),
    snow('blue'),
  )
  const world = await loader(first)
  t.after(() => world.dispose())
  await world.watch('road')
  assert.equal(first.reads.length, 2)
  world.nextHeat()
  const old = world.get('road')
  await world.update(second)
  await world.settled()
  assert.equal(second.reads.length, 3, 'shared deck is reused and unused asset stays cold')
  world.nextFrame()
  assert.ok(world.get('snow'))
  assert.equal(world.get('road'), old)
  world.nextHeat()
  assert.deepEqual(
    world.get('road').plan.groups.map((g) => g.id),
    ['support', 'bridge', 'road'],
  )
  await world.update(await release(feature('other', file('unused'))))
  world.nextFrame()
  assert.ok(world.get('road'))
  assert.equal(world.get('snow'), undefined)
  world.nextHeat()
  assert.equal(world.get('road'), undefined)
  await world.update(first)
  world.nextHeat()
  assert.equal(world.get('road').plan.groups.length, 1)
})

test('automatic prewarm follows the narrowest dependency and rechecks a missed expiry', async (t) => {
  const src = await release(
    feature('road', { start: 50, end: 900 }, requires('permit')),
    feature('permit', { start: 200, end: 300 }, file('road-data')),
    snow('foam'),
  )
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  const world = await loader(src, { preloadMs: 30 })
  t.after(() => world.dispose())
  await world.watch('road')
  t.mock.timers.tick(168)
  await turn()
  assert.equal(src.reads.length, 0)
  t.mock.timers.tick(1)
  await turn()
  assert.equal(src.reads.length, 2)
  assert.deepEqual(world.nextFrame(), [])
  assert.deepEqual(world.nextHeat(), [])
  t.mock.timers.tick(30)
  world.nextHeat()
  world.nextFrame()
  assert.ok(world.get('road') && world.get('snow'))
  t.mock.timers.setTime(300)
  world.nextFrame()
  assert.ok(world.get('road'))
  assert.equal(world.get('snow'), undefined)
  world.nextHeat()
  assert.equal(world.get('road'), undefined)
  await turn()
  assert.equal(world.stats().bytes, 0)
})

test('a broken optional asset leaves the required recipe available and retries independently', async (t) => {
  const src = await release(road('A'), snow('blue'))
  const hash = src.plan.groups.find((g) => g.id === 'snow').assets[0].hash
  const bytes = src.blobs.get(hash)
  src.blobs.set(hash, Buffer.from('oops'))
  const errors = []
  const world = await loader(src, { onError: (e, key) => errors.push([key, e.message]) })
  t.after(() => world.dispose())
  await world.watch('road')
  await world.settled()
  world.nextHeat()
  world.nextFrame()
  assert.equal(errors[0][0], 'snow')
  assert.ok(world.get('road'))
  assert.equal(world.get('snow'), undefined)
  src.blobs.set(hash, bytes)
  await world.sync()
  await world.settled()
  world.nextFrame()
  assert.ok(world.get('snow'))
  assert.equal(src.reads.length, 4)
})

test('a pending cosmetic yields even the only I/O slot to a later race', { timeout: 2000 }, async (t) => {
  const src = await release(road('A'), snow('blue'), feature('race', file('starting-grid')))
  const texture = src.plan.groups.find((g) => g.id === 'snow').assets[0].hash
  const first = Promise.withResolvers()
  const done = Promise.withResolvers()
  let tries = 0
  const world = await loader(
    {
      plan: src.plan,
      async read(hash, { signal }) {
        if (hash === texture) {
          if (++tries === 1) {
            first.resolve(signal)
            await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
          } else await done.promise
        }
        return src.read(hash)
      },
    },
    { concurrency: 1 },
  )
  t.after(() => {
    done.resolve()
    return world.dispose()
  })
  await world.watch('road')
  const signal = await first.promise
  world.nextHeat()
  assert.ok(world.get('road'))
  await world.watch('race')
  assert.equal(signal.aborted, true)
  world.nextHeat()
  world.nextFrame()
  assert.ok(world.get('race'))
  assert.equal(world.get('snow'), undefined)
  done.resolve()
  await world.settled()
  world.nextFrame()
  assert.ok(world.get('snow'))
})

test('a policy must explicitly allow entry and a backward clock must close the window', async (t) => {
  const src = await release(feature('race', { start: 5, end: 20 }))
  let time = 11,
    permission = Promise.resolve(true)
  const world = await loader(src, { auto: false, now: () => time, canActivate: () => permission })
  t.after(() => world.dispose())
  await world.watch('race')
  world.nextHeat()
  assert.equal(world.get('race'), undefined)
  permission = true
  world.nextHeat()
  assert.ok(world.get('race'))
  time = 4
  world.nextHeat()
  assert.equal(world.get('race'), undefined)
})

test('recycling the reader buffer cannot alter a verified static asset before publication', async (t) => {
  const src = await release(road('A'))
  const world = await loader(src)
  t.after(() => world.dispose())
  await world.watch('road')
  for (const bytes of src.blobs.values()) bytes.fill(0)
  world.nextHeat()
  const deck = src.plan.groups[0].assets.find(({ id }) => id === 'deck')
  assert.equal(new TextDecoder().decode(world.get('road').blobs.get(deck.hash)), 'A')
})

test('rejected, superseded and late candidates never replace a usable revision', async (t) => {
  const a = await release(road('A')),
    b = await release(road('B')),
    c = await release(road('C'))
  const bad = await release(road('oops'))
  bad.blobs.clear()
  let allowed = false
  const world = await loader(a, { canActivate: () => allowed })
  t.after(() => world.dispose())
  await world.watch('road')
  assert.deepEqual(world.nextHeat(), [])
  allowed = true
  world.nextHeat()
  const original = world.get('road')
  await assert.rejects(world.update(bad), /verification/)
  world.nextHeat()
  assert.equal(world.get('road'), original)
  const slow = Promise.withResolvers()
  const started = Promise.withResolvers()
  let stopped
  const change = world.update({
    ...b,
    async read(hash, { signal }) {
      stopped = signal
      started.resolve()
      await slow.promise
      return b.read(hash)
    },
  })
  await started.promise
  await world.update(c)
  assert.equal(stopped.aborted, true)
  world.nextHeat()
  slow.resolve()
  await change
  await turn()
  assert.deepEqual(world.nextHeat(), [])
  assert.equal(world.get('road').plan.revision, c.plan.revision)
})

test('a new window cannot keep the expired current race active on a veto', async (t) => {
  let now = 2,
    allowed = true
  const original = await release(feature('road', { end: 10 }, file('a')))
  const world = await loader(original, { now: () => now, canActivate: () => allowed, auto: false })
  t.after(() => world.dispose())
  await world.watch('road')
  world.nextHeat()
  allowed = false
  await world.update(await release(road('B')))
  world.nextHeat()
  assert.ok(world.get('road'))
  now = 10
  world.nextHeat()
  assert.equal(world.get('road'), undefined)
  allowed = true
  world.nextHeat()
  assert.ok(world.get('road'))
})

test('release waits for a host fence, then all borrowed source bytes are retired', async () => {
  const fence = Promise.withResolvers()
  const world = await loader(await release(road('A')), { retire: () => fence.promise })
  await world.watch('road')
  world.nextHeat()
  await world.unwatch('road')
  world.nextHeat()
  assert.ok(world.stats().bytes)
  fence.resolve()
  await world.dispose()
  assert.equal(world.stats().bytes, 0)
})
