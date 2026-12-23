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
import { dashboard, Chart, Panel, Highlight } from './examples/traits.mjs'
import scrolling from './examples/scrolling.mjs'
import basic from './examples/basic.mjs'
import { loadChart } from '../examples/traits.ts'
import { compileGraph } from './compiler.mjs'
import { openRelease, publish } from './cli.mjs'

async function source(features) {
  const { plan, blobs } = await compile(features)
  return { plan, read: (hash) => blobs.get(hash) }
}

const initial = await source(basic)
const updated = await source(scrolling)
const decode = {
  chart: ({ json }) => json('series'),
  highlight: ({ json }) => json('ink'),
}

test('static publications advance once and reject stale updates while a newer chart is loading', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-static-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = await compile(basic)
  const second = await compile(scrolling)
  assert.equal((await publish(root, first)).sequence, 1)
  const a = await openRelease(root)
  assert.deepEqual(await publish(root, first), a.head)
  const world = isolated()
  const failures = []
  const session = await dashboard.connect(world, a, decode, { onFailure: (event) => failures.push(event) })
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(Chart))
  await session.ready()
  session.nextHeat()
  const previous = world.get(Chart)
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
  await assert.rejects(session.update(initial), /Stale or conflicting/)
  assert.deepEqual(failures, Array(3).fill({ stage: 'head', code: 'invalid' }))
  assert.equal(world.get(Chart), previous)
  gate.resolve()
  await installing
  session.nextHeat()
  const latest = world.get(Chart)
  assert.equal(latest.center, -10)
  const retry = await openRelease(root)
  await session.update(retry)
  assert.deepEqual(session.nextHeat(), [])
  assert.equal(world.get(Chart), latest)
  await assert.rejects(session.update({ ...retry, plan: a.plan }), /revision mismatch/)
  await assert.rejects(
    session.update({ ...retry, head: { ...retry.head, hash: a.head.hash } }),
    /conflicting/,
  )
  assert.equal(world.get(Chart), latest)
  // An intentional rollback is a fresh publication.
  assert.equal((await publish(root, first)).sequence, 3)
  const rollback = await openRelease(root)
  await assert.rejects(session.update({ ...rollback, read: () => Uint8Array.of(0) }), /verification/)
  await assert.rejects(session.update(retry), /Stale or conflicting/)
  assert.equal(world.get(Chart), latest)
  await session.update(rollback)
  session.nextHeat()
  assert.equal(world.get(Chart).center, 0)
})

test('a restored plan alone has no publication order until its first valid head', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-restore-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await publish(root, await compile(basic))
  const first = await openRelease(root)
  await publish(root, await compile(scrolling))
  const newest = await openRelease(root)
  const world = isolated()
  // Retaining the plan but omitting the head discards the host's sequence.
  const restored = { plan: newest.plan, read: newest.read }
  const session = await dashboard.connect(world, restored, decode)
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(Chart))
  await session.ready()
  session.nextHeat()
  assert.equal(world.get(Chart).center, -10)
  await assert.rejects(session.update({ ...first, plan: newest.plan }), /revision mismatch/)
  await assert.rejects(
    session.update({ ...first, head: { ...first.head, sequence: 0 } }),
    /Invalid Stream head/,
  )
  await session.update(first)
  session.nextHeat()
  assert.equal(world.get(Chart).center, 0)
  await assert.rejects(session.update(restored), /Stale or conflicting/)
  await session.update(newest)
  session.nextHeat()
  await assert.rejects(session.update(first), /Stale or conflicting/)
  assert.equal(world.get(Chart).center, -10)
})

test('legacy static heads upgrade on publication and invalid sequences fail closed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stream-legacy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = await compile(basic)
  const { hash, revision } = await publish(root, first)
  const write = (sequence) =>
    writeFile(join(root, 'head.json'), JSON.stringify({ schema: 1, hash, revision, sequence }))
  await write()
  const legacy = await openRelease(root)
  const world = isolated()
  const session = await dashboard.connect(world, legacy, decode)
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
  await assert.rejects(publish(root, await compile(scrolling)), /Invalid Stream head/)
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
      const { plan, blobs } = await compileGraph(new URL('../examples/chart.stream.ts', import.meta.url))
      assert.deepEqual(plan.groups.find((group) => group.id === 'Chart').requires, ['Layout'])
      assert.deepEqual(await loadChart(world, { plan, read: (hash) => blobs.get(hash) }), {
        columns: 3,
        color: 'teal',
      })
    },
  )
}

test('existing, world and entity demand share one lease and the last exit releases it on refresh', async (t) => {
  const world = isolated()
  t.after(() => world.destroy())
  const panel = world.spawn(Panel, Needs(Chart))
  const retired = []
  let reads = 0
  const content = await dashboard.connect(
    world,
    {
      ...initial,
      read(hash) {
        reads++
        return initial.read(hash)
      },
    },
    decode,
    { retire: (type, data) => retired.push([type, data]) },
  )
  t.after(() => content.dispose())
  await assert.rejects(dashboard.connect(world, initial, decode), /already connected/)
  world.add(Needs(Chart))
  const extra = world.spawn(Needs(Chart))
  await content.ready()
  assert.equal(world.has(Chart), false)
  content.nextHeat()
  const current = world.get(Chart)
  assert.equal(current.center, 0)
  let seen
  world.query(Panel, Read(Global(Chart))).each((chart) => {
    seen = chart
  })
  assert.equal(seen, current)
  world.remove(Needs(Chart))
  world.destroy(panel)
  content.nextHeat()
  assert.equal(world.get(Chart), current)
  world.remove(extra, Needs(Chart))
  content.nextFrame()
  assert.equal(world.get(Chart), current)
  content.nextHeat()
  assert.equal(world.has(Chart), false)
  await content.dispose()
  assert.deepEqual(retired, [[Chart, current]])
  assert.equal(reads, 2)
  assert.equal(content.stats().bytes, 0)
})

test('two independent effect traits follow query membership and preserve host-owned overrides', async (t) => {
  const Legend = trait(),
    Border = trait()
  const schema = defineStream({ Chart: Legend, Border, Panel, Highlight })
  const { feature } = schema
  const world = isolated()
  const original = world.spawn(Panel, Highlight({ color: 'gold' }))
  const panel = world.spawn(Panel, Needs(Legend))
  const assets = await source([
    feature(Legend),
    feature(Border, Alongside(Legend), On(Panel)),
    feature(Highlight, Alongside(Legend), On(Panel)),
  ])
  const content = await schema.connect(world, assets, { Highlight: () => ({ color: 'blue' }) })
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  await content.ready()
  await content.settled()
  content.nextFrame()
  content.nextHeat()
  assert.ok(world.has(Legend))
  assert.ok(world.has(panel, Border))
  assert.equal(world.get(original, Highlight).color, 'gold')
  assert.equal(world.get(panel, Highlight).color, 'blue')
  world.remove(panel, Panel)
  assert.equal(world.has(panel, Border), false)
  assert.equal(world.has(panel, Highlight), false)
  world.add(panel, Panel)
  assert.equal(world.get(panel, Highlight).color, 'blue')
  world.remove(panel, Highlight)
  world.add(panel, Highlight({ color: 'pink' }))
  world.remove(panel, Needs(Legend))
  content.nextFrame()
  assert.equal(world.has(panel, Border), false)
  assert.equal(world.get(panel, Highlight).color, 'pink')
  assert.equal(world.get(original, Highlight).color, 'gold')
})

test('a request can predate a release and an existing singleton keeps ownership', async (t) => {
  const world = isolated()
  const content = await dashboard.connect(world, await source([]), decode)
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(Chart))
  await content.ready()
  content.nextHeat()
  assert.equal(world.has(Chart), false)
  world.add(Chart({ center: 1 }))
  await content.update(initial)
  content.nextHeat()
  assert.equal(world.get(Chart).center, 1)
  world.remove(Chart)
  content.nextHeat()
  assert.equal(world.get(Chart).center, 0)
  world.remove(Chart)
  world.add(Chart({ center: 2 }))
  await content.dispose()
  assert.equal(world.get(Chart).center, 2)
})

test('two isolated worlds can share traits and entity numbers while holding distinct releases', async (t) => {
  const left = isolated(),
    right = isolated()
  const a = await dashboard.connect(left, initial, decode)
  const b = await dashboard.connect(right, updated, decode)
  t.after(async () => {
    await a.dispose()
    await b.dispose()
    left.destroy()
    right.destroy()
  })
  assert.equal(left.spawn(Panel, Needs(Chart)), right.spawn(Panel, Needs(Chart)))
  await Promise.all([a.ready(), b.ready()])
  a.nextHeat()
  b.nextHeat()
  assert.equal(left.get(Chart).center, 0)
  assert.equal(right.get(Chart).center, -10)
  left.reset()
  await turn()
  assert.equal(a.stats().bytes, 0)
  assert.equal(right.get(Chart).center, -10)
  const fresh = await dashboard.connect(left, updated, decode)
  await a.dispose()
  left.add(Needs(Chart))
  await fresh.ready()
  fresh.nextHeat()
  assert.equal(left.get(Chart).center, -10)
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
