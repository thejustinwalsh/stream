import assert from 'node:assert/strict'
import { createAssetPool } from '@automata-pinata/stream'
import { objects } from '../spike/objects.mjs'
import { digest } from '../spike/plan.mjs'
import { property } from './seeds.mjs'

property('a batch reserves its distinct payloads atomically and in budget', async ({ int }, trace) => {
  const data = new Map()
  const unique = Array.from({ length: 2 + int(7) }, (_, i) => {
    const bytes = new Uint8Array(1 + int(255)).fill(i)
    const hash = digest(bytes)
    data.set(hash, bytes)
    return { hash, size: bytes.length }
  })
  const demand = [...unique, unique[int(unique.length)]]
  const bytes = unique.reduce((sum, row) => sum + row.size, 0)
  for (const budget of [bytes - 1, bytes]) {
    trace(`acquire ${unique.length} distinct payloads, ${bytes} bytes against ${budget} available`)
    const store = objects({ maxBytes: budget, concurrency: 1 + int(4) })
    const calls = []
    const task = store.acquire(demand, async (hash) => {
      calls.push(hash)
      return data.get(hash)
    })
    if (budget < bytes) {
      await assert.rejects(task, /budget/)
      assert.deepEqual(calls, [])
    } else {
      const lease = await task
      assert.deepEqual(calls.sort(), [...data.keys()].sort())
      assert.equal(store.stats().bytes, bytes)
      trace('release the entire batch')
      lease.release()
    }
    assert.deepEqual(store.stats(), { objects: 0, bytes: 0, running: 0, queued: 0 })
  }
})

property('the asset worker admission limit includes running and waiting work', async ({ int }, trace) => {
  const size = 1 + int(4),
    maxQueued = int(6)
  const pool = createAssetPool({
    size,
    maxQueued,
    createWorker: () => ({ postMessage() {}, terminate() {} }),
  })
  const submit = () => pool.prepare('json', Uint8Array.of(0), new AbortController().signal)
  // Inspect admission synchronously and then dispose, including on a broken
  // queue implementation. Waiting for a still queued job could mask a fault.
  trace(`saturate ${size} workers and ${maxQueued} queue slots, then submit one more`)
  const jobs = Array.from({ length: size + maxQueued + 1 }, submit)
  const done = Promise.allSettled(jobs)
  try {
    assert.deepEqual(pool.stats(), { workers: size, running: size, queued: maxQueued })
  } finally {
    pool.dispose()
  }
  trace('settle the overflow and all jobs after disposal')
  const results = await done
  assert.equal(results.at(-1).reason.message, 'Asset queue full')
  assert.ok(results.slice(0, -1).every((result) => result.reason?.message === 'Asset pool disposed'))
  assert.deepEqual(pool.stats(), { workers: 0, running: 0, queued: 0 })
})
