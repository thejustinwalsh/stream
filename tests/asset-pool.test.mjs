import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { createAssetPool } from '../dist/asset-pool.js'

class FakeWorker {
  terminated = false
  postMessage(message, transfer) {
    assert.deepEqual(transfer, [message.buffer])
    this.input = structuredClone(message, { transfer })
    assert.equal(message.buffer.byteLength, 0)
  }
  reply(value, id = this.input.id) {
    this.onmessage({ data: { id, ok: true, value } })
  }
  terminate() {
    this.terminated = true
  }
}

function setup(t, options) {
  const workers = []
  const pool = createAssetPool({
    createWorker() {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
    ...options,
  })
  t.after(pool.dispose)
  const prepare = (type, signal = new AbortController().signal) =>
    pool.prepare(type, Uint8Array.of(1), signal)
  return { workers, pool, prepare }
}

test('lazy bounded dispatch copies only the borrowed slice and reuses workers in FIFO order', async (t) => {
  const { pool, workers, prepare } = setup(t, { maxQueued: 2 })
  assert.equal(workers.length, 0)
  const cache = Buffer.from([0, 1, 2, 3])
  const first = pool.prepare('a', cache.subarray(1, 3), new AbortController().signal)
  assert.equal(workers.length, 1)
  assert.deepEqual([...new Uint8Array(workers[0].input.buffer)], [1, 2])
  assert.deepEqual([...cache], [0, 1, 2, 3])
  const rest = ['b', 'c', 'd'].map((type) => prepare(type))
  assert.deepEqual(pool.stats(), { workers: 2, running: 2, queued: 2 })
  await assert.rejects(prepare('overflow'), /queue full/)
  const [a, b] = workers
  const previous = b.input.id
  b.reply(2)
  assert.equal(b.input.type, 'c')
  b.reply('stale', previous)
  assert.equal(b.input.type, 'c')
  a.reply(1)
  assert.equal(a.input.type, 'd')
  b.reply(3)
  a.reply(4)
  assert.deepEqual(await Promise.all([first, ...rest]), [1, 2, 3, 4])
  assert.deepEqual(pool.stats(), { workers: 2, running: 0, queued: 0 })
})

test('aborting pending and active jobs frees capacity and prevents a late installation', async (t) => {
  const { workers, prepare, pool } = setup(t, { size: 1, maxQueued: 1 })
  await assert.rejects(prepare('pre', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(workers.length, 0)
  const active = new AbortController()
  const queued = new AbortController()
  const first = prepare('a', active.signal)
  const second = prepare('b', queued.signal)
  queued.abort()
  await assert.rejects(second, { name: 'AbortError' })
  const third = prepare('c')
  active.abort(Error('withdrawn'))
  await assert.rejects(first, /withdrawn/)
  assert(workers[0].terminated)
  workers[0].reply('late')
  assert.equal(workers[1].input.type, 'c')
  workers[1].reply('ready')
  assert.equal(await third, 'ready')
  assert.equal(pool.stats().running, 0)
})

test('timeout, crash and unreadable messages replace workers, decode errors allow reuse', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { workers, prepare } = setup(t, { size: 1, timeoutMs: 100 })
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((type) => prepare(type))
  t.mock.timers.tick(100)
  await assert.rejects(a, { name: 'TimeoutError' })
  workers[1].onerror({ preventDefault() {}, message: 'crash' })
  await assert.rejects(b, /crash/)
  workers[2].onmessageerror()
  await assert.rejects(c, /Unreadable/)
  assert(workers.slice(0, 3).every((worker) => worker.terminated))
  const last = workers[3]
  last.onmessage({ data: { id: last.input.id, ok: false, error: 'decode' } })
  await assert.rejects(d, /decode/)
  last.reply(5)
  assert.equal(await e, 5)
  assert.equal(workers.length, 4)
})

test('synchronous worker failures release capacity and disposal rejects all outstanding work', async (t) => {
  let attempts = 0
  const broken = new FakeWorker()
  broken.postMessage = () => {
    throw Error('send failed')
  }
  const good = new FakeWorker()
  const { prepare, pool } = setup(t, {
    size: 1,
    createWorker() {
      if (++attempts === 1) throw Error('create failed')
      return attempts === 2 ? broken : good
    },
  })
  const { signal } = new AbortController()
  await assert.rejects(prepare('a', signal), /create failed/)
  await assert.rejects(prepare('b', signal), /send failed/)
  assert(broken.terminated)
  const active = prepare('c', signal)
  const queued = prepare('d', signal)
  pool.dispose()
  assert(good.terminated)
  assert.deepEqual(pool.stats(), { workers: 0, running: 0, queued: 0 })
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  for (const promise of [active, queued, prepare('e', signal)]) await assert.rejects(promise, /disposed/)
})

test('invalid pool limits fail before any worker can start', () => {
  for (const options of [{ size: 0 }, { size: Infinity }, { maxQueued: -1 }, { timeoutMs: 0 }])
    assert.throws(() => createAssetPool(options), RangeError)
})

test('a host cancelling during worker creation never dispatches the cancelled borrow', async (t) => {
  const controller = new AbortController()
  const worker = new FakeWorker()
  const { prepare } = setup(t, {
    size: 1,
    maxQueued: 0,
    createWorker() {
      controller.abort()
      return worker
    },
  })
  await assert.rejects(prepare('a', controller.signal), { name: 'AbortError' })
  assert.equal(worker.input, undefined)
  const next = prepare('b')
  await assert.rejects(prepare('c'), /queue full/)
  worker.reply('ok')
  assert.equal(await next, 'ok')
})
