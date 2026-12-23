import assert from 'node:assert/strict'
import test from 'node:test'
import { createWorld } from 'koota/isolated'
import {
  Alongside,
  Asset,
  Needs,
  buildTree,
  connectTree,
  createAssetPool,
  createTree,
  defineStream,
  required,
  trait,
} from '@automata-pinata/stream'
import { assetStage } from '../dist/asset-stage.js'
import { compile } from './index.mjs'
import { loader } from './loader.mjs'

test('a cold catalog larger than the budget reports skipped optional art without reading it', async (t) => {
  const road = trait(),
    detail = trait(required()),
    cold = trait(required())
  const game = defineStream({ road, detail, cold })
  const { plan } = await compile([
    game.feature(road),
    game.feature(detail, Alongside(road), Asset({ id: 'art', source: Uint8Array.of(1) })),
    game.feature(cold, Asset({ id: 'later', source: Uint8Array.of(2, 3) })),
  ])
  const failures = []
  const content = await loader(
    { plan, read: assert.fail },
    {
      auto: false,
      maxBytes: 1,
      onError: assert.fail,
      onFailure: (event) => failures.push(event),
    },
  )
  t.after(content.dispose)
  await content.watch('road')
  await content.settled()
  assert.equal(content.nextHeat()[0].key, 'road')
  assert.deepEqual(content.nextFrame(), [])
  assert.equal(content.stats().bytes, 0)
  assert.deepEqual(failures, [
    {
      stage: 'plan',
      code: 'budget',
      optional: true,
      feature: 'detail',
      revision: plan.revision,
    },
  ])
})

for (const shared of [false, true]) {
  test(
    'one byte remains available for later required demand with ' + (shared ? 'shared' : 'distinct') + ' art',
    async (t) => {
      const road = trait(),
        detail = trait(required()),
        race = trait(required())
      const world = createWorld()
      const game = defineStream({ road, detail, race })
      const image = (n) => Asset({ id: 'image', source: Uint8Array.of(n) })
      const { plan, blobs } = await compile([
        game.feature(road),
        game.feature(detail, Alongside(road), image(shared ? 2 : 1)),
        game.feature(race, image(2)),
      ])
      const decode = ({ bytes }) => bytes('image')[0]
      const reads = []
      const content = await game.connect(
        world,
        {
          plan,
          read(hash) {
            reads.push(hash)
            return blobs.get(hash)
          },
        },
        { race: decode, detail: decode },
        { maxBytes: 1, onError: assert.fail },
      )
      t.after(async () => {
        await content.dispose()
        world.destroy()
      })
      world.add(Needs(road))
      await content.ready()
      await content.settled()
      content.nextHeat()
      content.nextFrame()
      assert.equal(world.has(road), true)
      assert.equal(world.has(detail), shared)
      assert.equal(reads.length, shared ? 1 : 0)
      world.add(Needs(race))
      await content.ready()
      content.nextHeat()
      assert.equal(world.get(race), 2)
      assert.equal(world.has(road), true)
      assert.equal(content.stats().bytes, 1)
      assert.equal(reads.length, 1)
      await content.sync()
      assert.deepEqual(content.nextHeat(), [])
      assert.equal(world.get(race), 2)
    },
  )
}

const source = (value) => new Uint8Array(Float32Array.of(value).buffer)
const file = (n) => ({ id: 'a' + n, type: 'f32', bytes: source(n) })
const files = (n) => Array.from({ length: n }, (_, i) => file(i))

function workers(t, options = {}, pause = () => false) {
  const jobs = []
  const pool = createAssetPool({
    ...options,
    createWorker() {
      return {
        postMessage({ id, buffer }) {
          const value = new Float32Array(buffer)
          const job = { value: value[0], finish: () => this.onmessage({ data: { ok: true, id, value } }) }
          this.job = job
          jobs.push(job)
          if (!pause(job)) queueMicrotask(job.finish)
        },
        terminate() {
          this.job.terminated = true
        },
      }
    },
  })
  t.after(pool.dispose)
  return { pool, jobs }
}

for (const n of [34, 35, 100]) {
  test(
    'a cold feature stages all ' + n + ' distinct processed assets through the default pool',
    async (t) => {
      const { pool, jobs } = workers(t)
      const tree = createTree()
      const { objects } = buildTree(tree, [
        { id: 'grid', variants: [{ capability: 'grid', data: null, assets: files(n) }] },
      ])
      const client = await connectTree(tree, {
        operations: { grid: ({ prepared }) => prepared.size },
        read: (hash) => objects.get(hash),
        assetPool: pool,
      })
      t.after(async () => {
        await client.dispose()
        tree.dispose()
      })
      assert.ok(await client.prepare(['grid']))
      assert.ok(client.commit())
      assert.deepEqual(client.plan().blocked, [])
      assert.deepEqual(client.active(), ['grid'])
      assert.equal(client.get('grid'), n)
      assert.equal(client.prepared('grid', 'a' + (n - 1))[0], n - 1)
      assert.equal(jobs.length, n)
      assert.deepEqual(pool.stats(), { workers: 2, running: 0, queued: 0 })
    },
  )
}

function group(stage, start, count, signal = new AbortController().signal) {
  const rows = Array.from({ length: count }, (_, i) => ({ type: 'f32', hash: String(start + i) }))
  const bytes = new Map(rows.map(({ hash }) => [hash, source(Number(hash))]))
  return stage.acquire(rows, bytes, signal)
}

test('concurrent groups share hashes and pace even independent stages on a zero queue pool', async (t) => {
  const { pool, jobs } = workers(t, { size: 1, maxQueued: 0 })
  const left = assetStage(pool),
    right = assetStage(pool)
  const batches = await Promise.all([group(left, 0, 50), group(left, 25, 50), group(right, 75, 25)])
  assert.equal(jobs.length, 100)
  assert.equal(new Set(jobs.map((job) => job.value)).size, 100)
  const shared = { type: 'f32', hash: '32' }
  assert.equal(batches[0].get(shared), batches[1].get(shared))
  for (const lease of batches) lease.release()
  assert.equal(pool.stats().running, 0)
})

test('abort drops an unsubmitted tail and a parked group while another pool borrower continues', async (t) => {
  const { pool, jobs } = workers(t, { size: 1, maxQueued: 0 }, (job) => job.value === 0)
  const stage = assetStage(pool)
  const old = new AbortController(),
    parked = new AbortController()
  const first = group(stage, 0, 100, old.signal)
  const second = group(stage, 100, 100, parked.signal)
  const next = group(stage, 200, 1)
  assert.deepEqual(pool.stats(), { workers: 1, running: 1, queued: 0 })
  parked.abort()
  await assert.rejects(second, { name: 'AbortError' })
  old.abort()
  await assert.rejects(first, { name: 'AbortError' })
  const ready = await next
  assert.deepEqual(
    jobs.map((job) => job.value),
    [0, 200],
  )
  assert.ok(jobs[0].terminated)
  ready.release()
})

test('an explicit prepared lease outlives its stage and releases exactly once', async () => {
  let signal
  const stage = assetStage({
    async prepare(_type, bytes, borrow) {
      signal = borrow
      return { bytes }
    },
  })
  const file = { type: 'f32', hash: '2' }
  const batch = await group(stage, 2, 1)
  const pin = batch.retain(file)
  assert.equal(pin.value, batch.get(file))
  batch.release()
  stage.dispose()
  assert.equal(batch.retain(file), undefined)
  assert.equal(signal.aborted, false)
  pin.release()
  pin.release()
  assert.ok(signal.aborted)
})

test('a required addition preempts the only worker held by optional detail', { timeout: 2000 }, async (t) => {
  const started = Promise.withResolvers()
  let waiting = true
  const { pool, jobs } = workers(t, { size: 1, maxQueued: 0 }, (job) => {
    if (job.value === 2) waiting = false
    if (job.value === 1 && waiting) {
      started.resolve()
      return true
    }
    return false
  })
  const road = trait(),
    detail = trait(required()),
    race = trait(required())
  const game = defineStream({ road, detail, race })
  const asset = (n) => Asset({ id: 'model', type: 'f32', source: source(n) })
  const { plan, blobs } = await compile([
    game.feature(road),
    game.feature(detail, Alongside(road), asset(1)),
    game.feature(race, asset(2)),
  ])
  const world = createWorld()
  const decode = ({ prepared }) => prepared('model')[0]
  const content = await game.connect(
    world,
    { plan, read: (hash) => blobs.get(hash) },
    { detail: decode, race: decode },
    { assetPool: pool },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(road))
  await started.promise
  world.add(Needs(race))
  await content.ready()
  content.nextHeat()
  assert.equal(world.get(race), 2)
  assert.ok(jobs[0].terminated)
  await content.settled()
  content.nextFrame()
  assert.equal(world.get(detail), 1)
  assert.deepEqual(
    jobs.map(({ value }) => value),
    [1, 2, 1],
  )
})
