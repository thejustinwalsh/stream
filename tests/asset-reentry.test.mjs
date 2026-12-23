import assert from 'node:assert/strict'
import test from 'node:test'
import { createAssetPool, isTransientDelivery } from '@automata-pinata/stream'
import { assetStage } from '../dist/asset-stage.js'

for (const maxQueued of [0, 1]) {
  test('a worker factory cannot overtake its own request with queue limit ' + maxQueued, async (t) => {
    const sent = []
    let nested, blocked
    const pool = createAssetPool({
      size: 1,
      maxQueued,
      createWorker() {
        if (!blocked) {
          blocked = pool.whenFull() ?? 'unexpectedly available'
          nested = submit('second')
        }
        return {
          postMessage({ type, id }) {
            sent.push({ type, reply: () => this.onmessage({ data: { id, ok: true, value: type } }) })
          },
          terminate() {},
        }
      },
    })
    t.after(pool.dispose)
    const submit = (type) =>
      pool.prepare(type, Uint8Array.of(1), new AbortController().signal).catch((e) => e)
    const first = submit('first')
    assert.deepEqual(
      sent.map((job) => job.type),
      ['first'],
    )
    assert.deepEqual(pool.stats(), { workers: 1, running: 1, queued: maxQueued })
    assert.ok(blocked instanceof Promise)
    let notified = false
    blocked.then(() => {
      notified = true
    })
    sent[0].reply()
    // Do not wait on the signal being tested. Its reaction must already
    // be queued, even if the next job took the slot in the same turn.
    await new Promise(queueMicrotask)
    assert.equal(notified, true)
    assert.equal(await first, 'first')
    if (maxQueued) {
      assert.equal(sent[1]?.type, 'second')
      sent[1].reply()
      assert.equal(await nested, 'second')
    } else assert.match((await nested).message, /queue full/)
  })
}

test('aborting a stage inside its worker factory releases the slot before a same-turn retry', async (t) => {
  const file = { type: 'json', hash: 'descriptor' }
  const input = new Map([[file.hash, Uint8Array.of(7)]])
  const owner = new AbortController()
  let created = 0,
    terminated = 0
  const pool = createAssetPool({
    size: 1,
    maxQueued: 0,
    createWorker() {
      const generation = ++created
      if (generation === 1) owner.abort(Error('cancel during startup'))
      return {
        postMessage({ id }) {
          queueMicrotask(() => this.onmessage({ data: { id, ok: true, value: generation } }))
        },
        terminate() {
          terminated++
        },
      }
    },
  })
  t.after(pool.dispose)
  const stage = assetStage(pool)
  t.after(stage.dispose)
  const cancelled = stage.acquire([file], input, owner.signal).catch((error) => error)
  // The first abort fires inside retain(), before the stage has recorded
  // its own slot. The asynchronous rejection handler runs too late.
  assert.equal(terminated, 1)
  assert.deepEqual(pool.stats(), { workers: 0, running: 0, queued: 0 })
  const retry = stage.acquire([file], input, new AbortController().signal)
  assert.equal(created, 2)
  assert.equal(await cancelled, owner.signal.reason)
  const replacement = await retry
  assert.equal(replacement.get(file), 2)
  replacement.release()
})

for (const fail of [false, true]) {
  test('a reentrant decoder shares one ' + (fail ? 'rejection' : 'value'), async () => {
    const file = { type: 'json', hash: 'descriptor' }
    const input = new Map([[file.hash, Uint8Array.of(7)]])
    let second,
      calls = 0
    const reason = Error('decode startup')
    const stage = assetStage({
      prepare() {
        if (++calls === 1) {
          second = load()
          if (fail) throw reason
        }
        return Promise.resolve({ calls })
      },
    })
    const load = () => stage.acquire([file], input, new AbortController().signal)
    const first = load()
    const results = await Promise.allSettled([first, second])
    assert.equal(calls, 1)
    if (fail) {
      for (const result of results) assert.equal(result.reason, reason)
      const replacement = await load()
      assert.equal(replacement.get(file).calls, 2)
      replacement.release()
    } else {
      const [a, b] = results.map((r) => r.value)
      assert.equal(a.get(file), b.get(file))
      b.release()
      const c = await load()
      assert.equal(a.get(file), c.get(file))
      assert.equal(calls, 1)
      c.release()
      a.release()
    }
    stage.dispose()
  })
}

test('a second owner joins a busy decoder before the first can abort it', async (t) => {
  const file = { type: 'json', hash: 'shared' }
  const input = new Map([[file.hash, Uint8Array.of(7)]])
  const pool = createAssetPool({
    size: 1,
    maxQueued: 0,
    createWorker: () => ({
      postMessage({ id }) {
        queueMicrotask(() => this.onmessage({ data: { id, ok: true, value: 7 } }))
      },
      terminate() {},
    }),
  })
  t.after(pool.dispose)
  const stage = assetStage(pool)
  t.after(stage.dispose)
  const first = new AbortController()
  const tasks = Promise.allSettled([
    stage.acquire([file], input, first.signal),
    stage.acquire([file], input, new AbortController().signal),
  ])
  first.abort()
  assert.deepEqual(pool.stats(), { workers: 1, running: 1, queued: 0 })
  const [cancelled, joined] = await tasks
  assert.equal(cancelled.reason, first.signal.reason)
  assert.equal(joined.value?.get(file), 7)
  joined.value.release()
})

test('decoder cleanup cannot read or release a surrendered group twice', async (t) => {
  const shared = { type: 'image', hash: 'shared' }
  const own = { type: 'image', hash: 'own' }
  const bytes = new Map([
    [shared.hash, Uint8Array.of(1)],
    [own.hash, Uint8Array.of(2)],
  ])
  const signals = []
  const stage = assetStage({
    async prepare(_type, input, signal) {
      signals.push(signal)
      return { input }
    },
  })
  t.after(stage.dispose)
  const first = await stage.acquire([shared, own], bytes, new AbortController().signal)
  const second = await stage.acquire([shared], bytes, new AbortController().signal)
  const value = second.get(shared)
  assert.equal(signals.length, 2)
  const during = []
  signals[1].addEventListener('abort', () => {
    during.push(first.get(own), first.retain(own))
    first.release()
  })
  first.release()
  assert.equal(second.get(shared), value)
  assert.equal(signals[0].aborted, false)
  assert.deepEqual(during, [undefined, undefined])
  second.release()
  assert.equal(signals[0].aborted, true)
})

test('a retryable HTTP status cannot override a terminal asset error', () => {
  assert.equal(isTransientDelivery({ status: 503, name: 'AbortError' }), false)
  for (const reason of ['budget', 'integrity']) {
    assert.equal(isTransientDelivery({ status: 503, reason }), false)
  }
})

test('a throwing factory releases every waiter on the reserved slot and allows fresh work', async (t) => {
  let calls = 0
  const awakened = []
  const pool = createAssetPool({
    size: 1,
    maxQueued: 0,
    createWorker() {
      if (++calls === 1) {
        for (const caller of ['a', 'b']) pool.whenFull().then(() => awakened.push(caller))
        throw Error('factory failed')
      }
      return {
        postMessage({ id }) {
          queueMicrotask(() => this.onmessage({ data: { id, ok: true, value: 'recovered' } }))
        },
        terminate() {},
      }
    },
  })
  t.after(() => pool.dispose())
  const submit = () => pool.prepare('example', Uint8Array.of(1), new AbortController().signal)
  await assert.rejects(submit(), /factory failed/)
  assert.deepEqual(awakened, ['a', 'b'])
  assert.equal(pool.whenFull(), undefined)
  assert.deepEqual(pool.stats(), { workers: 0, running: 0, queued: 0 })
  assert.equal(await submit(), 'recovered')
  assert.equal(calls, 2)
})
