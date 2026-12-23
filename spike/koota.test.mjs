import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { createWorld as isolated } from 'koota/isolated'
import {
  Alongside,
  createWorld,
  defineStream,
  Global,
  Needs,
  On,
  Read,
  trait,
  Window,
} from '@automata-pinata/stream'
import { compile } from './index.mjs'
import { racing, Race, Player, SnowTrail } from './examples/traits.mjs'
import winter from './examples/winter.mjs'
import summer from './examples/summer.mjs'
import { play } from '../examples/traits.ts'
import { compileGraph } from './compiler.mjs'
import { openRelease, publish } from './cli.mjs'

async function source(features) {
  const { plan, blobs } = await compile(features)
  return { plan, read: (hash) => blobs.get(hash) }
}

const warm = await source(summer)
const cold = await source(winter)
const decode = {
  race: ({ json }) => json('deck'),
  snow: ({ json }) => json('flake'),
}

test('static publications advance once and reject stale updates while a newer heat is loading', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-static-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = await compile(summer)
  const second = await compile(winter)
  assert.equal((await publish(root, first)).sequence, 1)
  const a = await openRelease(root)
  assert.deepEqual(await publish(root, first), a.head)
  const world = isolated()
  const failures = []
  const session = await racing.connect(world, a, decode, { onFailure: (event) => failures.push(event) })
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(Race))
  await session.ready()
  session.nextHeat()
  const previous = world.get(Race)
  assert.equal(previous.center, 0)
  assert.equal((await publish(root, second)).sequence, 2)
  const b = await openRelease(root)
  const gate = Promise.withResolvers()
  const head = { ...b.head }
  const installing = session.update({
    ...b,
    head,
    async read(...args) {
      await gate.promise
      return b.read(...args)
    },
  })
  // Callers cannot change the accepted sequence or the staged revision.
  head.sequence = 1
  b.plan.groups.length = 0
  await assert.rejects(session.update(a), /Stale or conflicting/)
  await assert.rejects(session.update({ ...a, head: { ...a.head, sequence: 2 } }), /Stale or conflicting/)
  await assert.rejects(session.update(warm), /Stale or conflicting/)
  assert.deepEqual(failures, Array(3).fill({ stage: 'head', code: 'invalid' }))
  assert.equal(world.get(Race), previous)
  gate.resolve()
  await installing
  session.nextHeat()
  const latest = world.get(Race)
  assert.equal(latest.center, -10)
  const retry = await openRelease(root)
  await session.update(retry)
  assert.deepEqual(session.nextHeat(), [])
  assert.equal(world.get(Race), latest)
  await assert.rejects(session.update({ ...retry, plan: a.plan }), /revision mismatch/)
  await assert.rejects(
    session.update({ ...retry, head: { ...retry.head, hash: a.head.hash } }),
    /conflicting/,
  )
  assert.equal(world.get(Race), latest)
  // An intentional rollback is a fresh publication.
  assert.equal((await publish(root, first)).sequence, 3)
  const rollback = await openRelease(root)
  await assert.rejects(session.update({ ...rollback, read: () => Uint8Array.of(0) }), /verification/)
  await assert.rejects(session.update(retry), /Stale or conflicting/)
  assert.equal(world.get(Race), latest)
  await session.update(rollback)
  session.nextHeat()
  assert.equal(world.get(Race).center, 0)
})

test('a restored plan alone has no publication order until its first valid head', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-restore-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await publish(root, await compile(summer))
  const first = await openRelease(root)
  await publish(root, await compile(winter))
  const newest = await openRelease(root)
  const world = isolated()
  // Retaining the plan but omitting the head discards the host's sequence.
  const restored = { plan: newest.plan, read: newest.read }
  const session = await racing.connect(world, restored, decode)
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(Race))
  await session.ready()
  session.nextHeat()
  assert.equal(world.get(Race).center, -10)
  await assert.rejects(session.update({ ...first, plan: newest.plan }), /revision mismatch/)
  await assert.rejects(
    session.update({ ...first, head: { ...first.head, sequence: 0 } }),
    /Invalid Stream head/,
  )
  await session.update(first)
  session.nextHeat()
  assert.equal(world.get(Race).center, 0)
  await assert.rejects(session.update(restored), /Stale or conflicting/)
  await session.update(newest)
  session.nextHeat()
  await assert.rejects(session.update(first), /Stale or conflicting/)
  assert.equal(world.get(Race).center, -10)
})

test('legacy static heads upgrade on publication and invalid sequences fail closed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-legacy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = await compile(summer)
  const { hash, revision } = await publish(root, first)
  const write = (sequence) =>
    writeFile(join(root, 'head.json'), JSON.stringify({ schema: 1, hash, revision, sequence }))
  await write()
  const legacy = await openRelease(root)
  const world = isolated()
  const session = await racing.connect(world, legacy, decode)
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  await session.update(legacy)
  assert.equal((await publish(root, first)).sequence, 1)
  await session.update(await openRelease(root))
  await assert.rejects(session.update(legacy), /Stale or conflicting/)
  for (const sequence of [null, '2', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await write(sequence)
    await assert.rejects(openRelease(root), /Invalid Stream head/)
    await assert.rejects(publish(root, first), /Invalid Stream head/)
  }
  await write(Number.MAX_SAFE_INTEGER)
  await assert.rejects(publish(root, await compile(winter)), /Invalid Stream head/)
  assert.equal((await openRelease(root)).head.hash, hash)
})

for (const create of [createWorld, isolated]) {
  test(
    'typed example reads through native traits in ' +
      (create === isolated ? 'an isolated' : 'a default') +
      ' world',
    async (t) => {
      const world = create()
      t.after(() => world.destroy())
      const { plan, blobs } = await compileGraph(new URL('../examples/heat.stream.ts', import.meta.url))
      assert.equal(plan.speed.keepPercent, 90)
      assert.deepEqual(await play(world, { plan, read: (hash) => blobs.get(hash) }), {
        laps: 3,
        color: 'mint',
      })
    },
  )
}

test('existing, world and entity demand share one lease and the last exit releases it at a heat', async (t) => {
  const world = isolated()
  t.after(() => world.destroy())
  const pilot = world.spawn(Player, Needs(Race))
  const retired = []
  let reads = 0
  const content = await racing.connect(
    world,
    {
      ...warm,
      read(hash) {
        reads++
        return warm.read(hash)
      },
    },
    decode,
    { retire: (type, data) => retired.push([type, data]) },
  )
  t.after(() => content.dispose())
  await assert.rejects(racing.connect(world, warm, decode), /already connected/)
  world.add(Needs(Race))
  const extra = world.spawn(Needs(Race))
  await content.ready()
  assert.equal(world.has(Race), false)
  content.nextHeat()
  const current = world.get(Race)
  assert.equal(current.center, 0)
  let seen
  world.query(Player, Read(Global(Race))).each((race) => {
    seen = race
  })
  assert.equal(seen, current)
  world.remove(Needs(Race))
  world.destroy(pilot)
  content.nextHeat()
  assert.equal(world.get(Race), current)
  world.remove(extra, Needs(Race))
  content.nextFrame()
  assert.equal(world.get(Race), current)
  content.nextHeat()
  assert.equal(world.has(Race), false)
  await content.dispose()
  assert.deepEqual(retired, [[Race, current]])
  assert.equal(reads, 2)
  assert.equal(content.stats().bytes, 0)
})

test('two independent effect traits follow query membership and preserve game-owned overrides', async (t) => {
  const Medal = trait(),
    Streak = trait()
  const schema = defineStream({ Race: Medal, Streak, Player, SnowTrail })
  const { feature } = schema
  const world = isolated()
  const original = world.spawn(Player, SnowTrail({ color: 'gold' }))
  const pilot = world.spawn(Player, Needs(Medal))
  const assets = await source([
    feature(Medal),
    feature(Streak, Alongside(Medal), On(Player)),
    feature(SnowTrail, Alongside(Medal), On(Player)),
  ])
  const content = await schema.connect(world, assets, { SnowTrail: () => ({ color: 'blue' }) })
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  await content.ready()
  await content.settled()
  content.nextFrame()
  content.nextHeat()
  assert.ok(world.has(Medal))
  assert.ok(world.has(pilot, Streak))
  assert.equal(world.get(original, SnowTrail).color, 'gold')
  assert.equal(world.get(pilot, SnowTrail).color, 'blue')
  world.remove(pilot, Player)
  assert.equal(world.has(pilot, Streak), false)
  assert.equal(world.has(pilot, SnowTrail), false)
  world.add(pilot, Player)
  assert.equal(world.get(pilot, SnowTrail).color, 'blue')
  world.remove(pilot, SnowTrail)
  world.add(pilot, SnowTrail({ color: 'pink' }))
  world.remove(pilot, Needs(Medal))
  content.nextFrame()
  assert.equal(world.has(pilot, Streak), false)
  assert.equal(world.get(pilot, SnowTrail).color, 'pink')
  assert.equal(world.get(original, SnowTrail).color, 'gold')
})

test('a request can predate a release and an existing singleton keeps ownership', async (t) => {
  const world = isolated()
  const content = await racing.connect(world, await source([]), decode)
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(Race))
  await content.ready()
  content.nextHeat()
  assert.equal(world.has(Race), false)
  world.add(Race({ center: 1 }))
  await content.update(warm)
  content.nextHeat()
  assert.equal(world.get(Race).center, 1)
  world.remove(Race)
  content.nextHeat()
  assert.equal(world.get(Race).center, 0)
  world.remove(Race)
  world.add(Race({ center: 2 }))
  await content.dispose()
  assert.equal(world.get(Race).center, 2)
})

test('two isolated worlds can share traits and entity numbers while holding distinct releases', async (t) => {
  const left = isolated(),
    right = isolated()
  const a = await racing.connect(left, warm, decode)
  const b = await racing.connect(right, cold, decode)
  t.after(async () => {
    await a.dispose()
    await b.dispose()
    left.destroy()
    right.destroy()
  })
  assert.equal(left.spawn(Player, Needs(Race)), right.spawn(Player, Needs(Race)))
  await Promise.all([a.ready(), b.ready()])
  a.nextHeat()
  b.nextHeat()
  assert.equal(left.get(Race).center, 0)
  assert.equal(right.get(Race).center, -10)
  left.reset()
  await turn()
  assert.equal(a.stats().bytes, 0)
  assert.equal(right.get(Race).center, -10)
  const fresh = await racing.connect(left, cold, decode)
  await a.dispose()
  left.add(Needs(Race))
  await fresh.ready()
  fresh.nextHeat()
  assert.equal(left.get(Race).center, -10)
  await fresh.dispose()
})

test('a timed tag closes at the host boundary and bindings detach on world shutdown', async () => {
  const Event = trait()
  const schema = defineStream({ Event })
  let now = 0
  const errors = []
  const world = isolated()
  const content = await schema.connect(
    world,
    await source([schema.feature(Event, Window({ start: 5, end: 10 }))]),
    {},
    { auto: false, now: () => now, onError: (e) => errors.push(e) },
  )
  world.add(Needs(Event))
  await content.ready()
  content.nextHeat()
  assert.equal(world.has(Event), false)
  now = 5
  await content.sync()
  content.nextHeat()
  assert.equal(world.has(Event), true)
  now = 10
  content.nextFrame()
  assert.equal(world.has(Event), true)
  content.nextHeat()
  assert.equal(world.has(Event), false)
  world.destroy()
  await content.dispose()
  assert.deepEqual(errors, [])
})
