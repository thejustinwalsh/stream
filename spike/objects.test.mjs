import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setImmediate as next } from 'node:timers/promises'
import { objects } from './objects.mjs'
import { digest } from './plan.mjs'

const bytes = new Map()
function asset(id) {
  const data = Buffer.from(id)
  const hash = digest(data)
  bytes.set(hash, data)
  return { id, hash, size: data.byteLength }
}
const a = asset('aa'),
  b = asset('bb'),
  c = asset('cc')
const empty = { bytes: 0, objects: 0, running: 0, queued: 0 }

test('multiple owners share one pending fetch, an individual abort leaves remaining owners intact', async () => {
  const store = objects({ maxBytes: 2 })
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let reads = 0
  function read(hash, { signal }) {
    reads++
    started.resolve(signal)
    return gate.promise
  }
  const ctrl = new AbortController()
  const owner = store.acquire([a, { ...a, id: 'alias' }], read, ctrl.signal)
  const signal = await started.promise
  const other = store.acquire([a], read)
  ctrl.abort()
  await assert.rejects(owner, { name: 'AbortError' })
  assert.equal(signal.aborted, false)
  assert.equal(store.stats().bytes, 2)
  gate.resolve(bytes.get(a.hash))
  const lease = await other
  const late = await store.acquire([a], read)
  assert.equal(lease.blobs.get(a.hash), late.blobs.get(a.hash))
  assert.equal(reads, 1)
  lease.release()
  lease.release()
  assert.equal(lease.blobs.size, 0)
  assert.deepEqual(late.blobs.get(a.hash), bytes.get(a.hash))
  late.release()
  assert.deepEqual(store.stats(), empty)
})

test('reservations are atomic across distinct bytes, queued objects and shared hashes', async () => {
  const store = objects({ maxBytes: 4, concurrency: 1 })
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const loading = store.acquire([a, b], async (hash) => {
    started.resolve()
    await gate.promise
    return bytes.get(hash)
  })
  await started.promise
  const before = { bytes: 4, objects: 2, running: 1, queued: 1 }
  assert.deepEqual(store.stats(), before)
  await assert.rejects(store.acquire([a, c], assert.fail), /budget/)
  await assert.rejects(store.acquire([a, { ...a, size: 3 }], assert.fail), /size/)
  assert.deepEqual(store.stats(), before)
  gate.resolve()
  const held = await loading
  held.release()
  assert.deepEqual(store.stats(), empty)
})

test('bounded concurrency and cancellation stop pending work even when one reader ignores abort', async () => {
  const store = objects({ maxBytes: 6, concurrency: 2 })
  const ctrl = new AbortController()
  const signals = []
  const gate = Promise.withResolvers()
  const pending = store.acquire(
    [a, b, c],
    async (hash, { signal }) => {
      signals.push(signal)
      await gate.promise
      return bytes.get(hash)
    },
    ctrl.signal,
  )
  await next()
  assert.equal(signals.length, 2)
  ctrl.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(signals.every((s) => s.aborted))
  const replacement = store.acquire([a], (hash) => bytes.get(hash))
  assert.equal(store.stats().queued, 1)
  gate.resolve()
  const held = await replacement
  assert.equal(signals.length, 2)
  assert.equal(held.blobs.get(a.hash), bytes.get(a.hash))
  held.release()
  assert.deepEqual(store.stats(), empty)
})

test('failed reads, length and digest mismatches release every reservation and allow a retry', async () => {
  const store = objects({ maxBytes: 4 })
  await assert.rejects(store.acquire([a], assert.fail, AbortSignal.abort()), { name: 'AbortError' })
  for (const fail of [
    () => {
      throw Error('bad read')
    },
    () => Buffer.alloc(0),
    () => Buffer.from('xx'),
  ]) {
    await assert.rejects(
      store.acquire([a, b], (hash) => (hash === a.hash ? bytes.get(hash) : fail())),
      /bad read|verification/,
    )
    assert.deepEqual(store.stats(), empty)
  }
  const held = await store.acquire([a, b], (hash) => bytes.get(hash))
  assert.equal(held.blobs.size, 2)
  held.release()
  assert.deepEqual(store.stats(), empty)
})
