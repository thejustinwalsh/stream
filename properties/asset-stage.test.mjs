import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createAssetPool } from '@automata-pinata/stream'
import { assetStage } from '../dist/asset-stage.js'
import { property } from './seeds.mjs'

// A browser bitmap must be closed exactly once even if its decoder posts
// after cancellation. The host may pin a value past its group's lifetime.
property('decoded leases and pins share only equal processor/hash pairs', async ({ int, pick }, trace) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'ImageBitmap')
  class Bitmap {
    closed = 0
    close() {
      this.closed++
    }
  }
  globalThis.ImageBitmap = Bitmap
  const work = []
  let reenter
  const stage = assetStage({
    prepare(type, bytes, signal) {
      const ready = Promise.withResolvers()
      work.push({ type, bytes, signal, ...ready })
      const run = reenter
      reenter = undefined
      run?.()
      return ready.promise
    },
  })
  const hash = String(int(1000))
  const bytes = new Map([[hash, Uint8Array.of(8)]])
  const file = { hash, type: 'image' }
  function load(descriptor = file) {
    const owner = new AbortController()
    const task = stage.acquire([descriptor, descriptor], bytes, owner.signal)
    return { owner, task }
  }
  try {
    trace('abandon an entire group of pending decodes')
    const owners = Array.from({ length: 2 + int(4) }, () => load())
    const waiting = Promise.allSettled(owners.map((owner) => owner.task))
    assert.equal(work.length, 1)
    while (owners.length) {
      owners.splice(int(owners.length), 1)[0].owner.abort()
      assert.equal(work[0].signal.aborted, !owners.length)
    }
    await tick()
    const stale = new Bitmap()
    work[0].resolve(stale)
    for (const outcome of await waiting) assert.equal(outcome.reason?.name, 'AbortError')
    await tick()
    assert.equal(stale.closed, 1)
    const synchronous = !!int(2)
    trace('join a decoder during startup and ' + (synchronous ? 'throw' : 'reject later'))
    const reason = Error('failed decode')
    const joined = []
    reenter = () => {
      for (let i = 0, n = 1 + int(4); i < n; i++) joined.push(load())
      if (synchronous) throw reason
    }
    const failed = [load(), ...joined]
    assert.ok(failed.length > 1)
    assert.equal(work.length, 2)
    if (!synchronous) work[1].reject(reason)
    for (const item of await Promise.allSettled(failed.map((owner) => owner.task)))
      assert.equal(item.reason, reason)
    assert.equal(work[1].signal.aborted, true)
    const model = { hash, type: 'json' }
    const other = load(model)
    const current = Array.from({ length: 2 + int(5) }, () => load())
    assert.deepEqual(
      work.slice(2).map((task) => task.type),
      [model.type, file.type],
    )
    const bitmap = new Bitmap()
    const metadata = { sprite: true }
    for (const i of pick([
      [2, 3],
      [3, 2],
    ]))
      work[i].resolve(i === 2 ? metadata : bitmap)
    const config = await other.task
    assert.equal(config.get(model), metadata)
    config.release()
    assert.equal(work[2].signal.aborted, true)
    const groups = await Promise.all(current.map((owner) => owner.task))
    const pins = []
    for (const group of groups) {
      assert.equal(group.get(file), bitmap)
      const pin = group.retain(file)
      assert.equal(pin?.value, bitmap)
      pins.push(pin)
    }
    trace('release groups with asynchronous external leases still alive')
    while (groups.length) {
      const group = groups.splice(int(groups.length), 1)[0]
      group.release()
      group.release()
      assert.equal(group.retain(file), undefined)
      assert.equal(bitmap.closed, 0)
    }
    stage.dispose()
    while (pins.length) {
      const pin = pins.splice(int(pins.length), 1)[0]
      pin.release()
      pin.release()
      assert.equal(work[3].signal.aborted, !pins.length)
      assert.equal(bitmap.closed, Number(!pins.length))
    }
  } finally {
    stage.dispose()
    if (original) Object.defineProperty(globalThis, 'ImageBitmap', original)
    else delete globalThis.ImageBitmap
  }
})

property(
  'parallel stages pace distinct descriptors against one shared worker limit',
  async ({ int, pick }, trace) => {
    const width = 2 + int(3)
    const size = width + 1
    const posted = []
    const running = []
    const pool = createAssetPool({
      size,
      maxQueued: 0,
      createWorker() {
        return {
          postMessage({ id, buffer }) {
            const value = new Uint8Array(buffer)[0]
            posted.push(value)
            running.push({
              value,
              reply: () => this.onmessage({ data: { id, ok: true, value } }),
            })
          },
          terminate() {},
        }
      },
    })
    // Each stage can borrow up to width workers. Together they must recheck
    // capacity after every shared wake, even when several workers reply at once.
    const executor = { ...pool, parallelism: width }
    const bytes = new Map()
    function group(start) {
      const values = Array.from({ length: size + 2 + int(6) }, (_, i) => start + i)
      const files = values.map((value) => {
        bytes.set(String(value), Uint8Array.of(value))
        return { hash: String(value), type: 'json' }
      })
      const descriptors = files.flatMap((file) =>
        int(2) ? [file, file] : [{ ...file, type: 'bytes' }, file],
      )
      const stage = assetStage(executor)
      const result = { stage, files, values, remaining: new Set(values) }
      stage.acquire(descriptors, bytes, new AbortController().signal).then(
        (lease) => (result.lease = lease),
        (error) => (result.error = error),
      )
      return result
    }
    const a = group(1)
    const blocked = assetStage(executor)
    let b
    try {
      trace('borrow ' + width + ' of ' + size + ' workers before competing for the last one')
      assert.deepEqual(posted, a.values.slice(0, width))
      b = group(100)
      assert.equal(running.length, size)
      const superseded = new AbortController()
      let accesses = 0
      const waiting = blocked.acquire(
        [{ hash: 'unused', type: 'json' }],
        {
          get() {
            accesses++
            return Uint8Array.of(255)
          },
        },
        superseded.signal,
      )
      superseded.abort()
      await assert.rejects(waiting, (error) => error === superseded.signal.reason)
      assert.equal(accesses, 0)
      const groups = [a, b]
      for (;;) {
        await tick()
        const demand = groups.reduce((n, g) => n + Math.min(width, g.remaining.size), 0)
        const expected = Math.min(size, demand)
        assert.equal(running.length, expected)
        assert.equal(pool.stats().queued, 0)
        for (const g of groups) {
          assert.equal(g.error, undefined)
          assert.equal(!!g.lease, !g.remaining.size)
          assert.ok(running.filter(({ value }) => g.remaining.has(value)).length <= width)
        }
        if (!expected) break
        const burst = 1 + int(expected)
        trace('complete ' + burst + ' of ' + expected + ' jobs after ' + posted.length + ' posts')
        for (let i = 0; i < burst; i++) {
          const job = pick(running)
          running.splice(running.indexOf(job), 1)
          assert.ok(groups.some((g) => g.remaining.delete(job.value)))
          job.reply()
        }
      }
      assert.equal(accesses, 0)
      for (const { lease, files, values } of groups) {
        assert.deepEqual(
          posted.filter((v) => values.includes(v)),
          values,
        )
        assert.deepEqual(
          files.map((file) => lease.get(file)),
          values,
        )
      }
    } finally {
      for (const group of [a, b]) {
        group?.lease?.release()
        group?.stage.dispose()
      }
      blocked.dispose()
      pool.dispose()
    }
  },
)
