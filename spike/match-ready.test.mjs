import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildTree,
  createTree,
  createLiveRoom,
  createLivePeer,
  checkCompatibility,
  encodeRelease,
  isTransientDelivery,
  retryDelivery,
} from '@automata-pinata/stream'
import { digest } from './plan.mjs'

const operations = {
  'float.v1': ({ prepared }) => prepared.get('speed')[0],
  'raw.v1': ({ assets }) => assets.get('speed')[0],
}
const raw = (value) => ({
  capability: 'raw.v1',
  data: 0,
  assets: [{ id: 'speed', bytes: Uint8Array.of(value) }],
})
const typed = {
  capability: 'float.v1',
  data: 0,
  assets: [{ id: 'speed', bytes: Uint8Array.of(0, 0, 128, 64), type: 'f32' }],
}
const pilot = { id: 'alice', capabilities: Object.keys(operations), processors: ['f32'] }

function fixture(t, read, options = {}) {
  const tree = createTree()
  const files = new Map()
  let head
  const counts = new Map()
  const decoded = []
  const runtime = {
    contract: 'speed',
    operations,
    processors: ['f32'],
    read: (hash) => files.get('objects/' + hash),
    assetPool: {
      async prepare(type, bytes) {
        decoded.push(type)
        return new Float32Array(bytes.slice().buffer)
      },
    },
  }
  const room = createLiveRoom({ ...runtime, players: [pilot] })
  const peer = createLivePeer({
    ...runtime,
    ...options,
    read(hash, { signal }) {
      counts.set(hash, (counts.get(hash) ?? 0) + 1)
      return read ? read(hash, runtime.read(hash), signal) : runtime.read(hash)
    },
  })
  async function offer(variants = [raw(2)]) {
    const release = encodeRelease(buildTree(tree, [{ id: 'race', variants }]), head)
    head = release.head
    for (const [key, bytes] of release.files) files.set(key, bytes)
    return room.propose({ head, roots: ['race'], at: 12 })
  }
  t.after(async () => {
    await Promise.all([room.dispose(), peer.dispose()])
    tree.dispose()
  })
  return { offer, room, peer, counts, decoded }
}

test('one ready call retries only the missing object without changing an active race', async (t) => {
  const missing = digest(Uint8Array.of(7))
  let available = false
  const { room, peer, offer, counts } = fixture(t, (hash, bytes) => {
    if (hash === missing && !available) throw Object.assign(Error('try later'), { status: 503 })
    return bytes
  })
  const initial = await offer()
  assert.ok(room.ack('alice', await peer.ready(initial)))
  peer.tick(room.tick(1, 12))
  const next = await offer([raw(7)])
  const update = structuredClone(next)
  const progress = []
  const pending = peer.ready(update, {
    onProgress(event) {
      progress.push(event)
      available = true
    },
  })
  update.round = 'different'
  const receipt = await pending
  assert.equal(counts.get(missing), 2)
  assert.equal(progress.length, 1)
  assert.equal(progress[0].attempt, 1)
  assert.equal(counts.get(next.head.patch.hash), 1)
  assert.equal(counts.has(next.head.snapshot.hash), false)
  assert.ok(room.ack('alice', receipt))
  peer.tick(room.tick(2, 13))
  assert.equal(peer.get('race'), 2)
  room.finish()
  peer.finish()
  peer.tick(room.tick(3, 14))
  assert.equal(peer.get('race'), 7)
  assert.equal(peer.digest, room.digest)
})

test('a rejected progress callback cannot break a ready receipt or its active race', async (t) => {
  const missing = digest(Uint8Array.of(2))
  let attempts = 0
  const { room, peer, offer } = fixture(t, (hash, bytes) => {
    if (hash === missing && ++attempts === 1) throw TypeError('offline')
    return bytes
  })
  const observer = Promise.withResolvers()
  const progress = []
  const receipt = await peer.ready(await offer(), {
    async onProgress({ attempt }) {
      progress.push(attempt)
      await observer.promise
    },
  })
  assert.equal(attempts, 2)
  assert.deepEqual(progress, [1])
  assert.ok(room.ack('alice', receipt))
  peer.tick(room.tick(1, 12))
  observer.reject(Error('dashboard offline'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(peer.get('race'), 2)
  assert.equal(peer.digest, room.digest)
})

test('aborting, expiring or replacing an offer rejects hung reads and cannot leak an old receipt', async (t) => {
  const blocked = digest(Uint8Array.of(2))
  const abandoned = Promise.withResolvers()
  let held = abandoned
  let started = Promise.withResolvers()
  const { room, peer, offer, counts } = fixture(t, (hash, bytes, signal) => {
    if (hash !== blocked) return bytes
    started.resolve(signal)
    return held.promise
  })
  const old = await offer()
  const controller = new AbortController()
  const pending = peer.ready(old, { signal: controller.signal })
  const signal = await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(signal.aborted, true)
  await assert.rejects(peer.ready(old, { deadline: Date.now() + 50 }), { name: 'TimeoutError' })
  held = Promise.withResolvers()
  started = Promise.withResolvers()
  const late = peer.ready(old)
  await started.promise
  const next = await offer([raw(9)])
  const current = peer.ready(next)
  await assert.rejects(late, { name: 'AbortError' })
  held.resolve(Uint8Array.of(2))
  assert.ok(room.ack('alice', await current))
  peer.tick(room.tick(1, 12))
  abandoned.reject(Error('late failure after abort and timeout'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(peer.get('race'), 9)
  assert.equal(counts.get(old.head.snapshot.hash), 1)
})

test('progress errors cannot replace the final read error or prevent a retry', async () => {
  const transport = TypeError('delivery failed')
  let attempts = 0
  await assert.rejects(
    retryDelivery(
      () => {
        attempts++
        throw transport
      },
      {
        maxAttempts: 2,
        onProgress() {
          throw Error('observer failed')
        },
      },
    ),
    (error) => error === transport,
  )
  assert.equal(attempts, 2)
  // A policy callback decides the outcome. Its failure must still reach the caller.
  const policy = Error('policy failed')
  await assert.rejects(
    retryDelivery(() => Promise.reject(transport), {
      shouldRetry(error) {
        assert.equal(error, transport)
        throw policy
      },
    }),
    (error) => error === policy,
  )
})

test('bad bytes and missing host capabilities are terminal for this offer', async (t) => {
  const { peer, offer, counts } = fixture(t, (_, bytes) => (bytes.length === 1 ? Uint8Array.of(99) : bytes))
  const initial = await offer()
  await assert.rejects(peer.ready({ ...initial, capabilities: ['missing.v2'] }), /Missing match capability/)
  assert.equal(counts.size, 0)
  await assert.rejects(peer.ready(initial), /unavailable/)
  assert.equal(counts.get(digest(Uint8Array.of(2))), 1)
})

test('retry policy bounds attempts, rejects permanent failures and aborts during backoff', async () => {
  for (const [status, expected] of [
    [403, 1],
    [408, 2],
    [429, 2],
    [500, 2],
  ]) {
    let tries = 0
    await assert.rejects(
      retryDelivery(
        () => {
          tries++
          throw Object.assign(Error('read'), { status })
        },
        { maxAttempts: 2 },
      ),
      /read/,
    )
    assert.equal(tries, expected)
  }
  const abort = new AbortController()
  await assert.rejects(
    retryDelivery(
      () => {
        throw TypeError('offline')
      },
      { signal: abort.signal, onProgress: () => abort.abort() },
    ),
    { name: 'AbortError' },
  )
  await assert.rejects(
    retryDelivery(() => 1, { maxAttempts: 0 }),
    RangeError,
  )
  await assert.rejects(
    retryDelivery(() => 1, { deadline: 0 }),
    { name: 'TimeoutError' },
  )
})

test('a deadline that expires on entry rejects only the caller and never starts a read', async (t) => {
  let calls = 0
  t.mock.method(Date, 'now', () => (++calls <= 2 ? 100 : 101))
  const read = t.mock.fn()
  await assert.rejects(retryDelivery(read, { deadline: 101 }), { name: 'TimeoutError' })
  assert.equal(read.mock.callCount(), 0)
  // Give Node a chance to surface any unhandled abort rejection.
  await new Promise((resolve) => setImmediate(resolve))
})

test('transport retries stop immediately on invalid, stale or conflicting releases', async () => {
  assert.ok(isTransientDelivery(new TypeError('fetch failed')))
  assert.ok(isTransientDelivery(new DOMException('network', 'NetworkError')))
  assert.ok(isTransientDelivery(new DOMException('timed out', 'TimeoutError')))
  for (const error of [
    Error('Stale or conflicting Stream sequence'),
    Error('Stream release integrity check failed'),
    new SyntaxError('invalid metadata'),
    new DOMException('superseded', 'AbortError'),
    Object.assign(new TypeError('bad object'), { reason: 'integrity' }),
  ]) {
    let attempts = 0
    await assert.rejects(
      retryDelivery(
        () => {
          attempts++
          throw error
        },
        { maxAttempts: 2 },
      ),
      (thrown) => thrown === error,
    )
    assert.equal(attempts, 1)
  }
})

test('Node host and peer both prepare typed assets, negotiate raw fallback, and fail closed without a processor', async (t) => {
  const { offer, peer, room, decoded } = fixture(t)
  const initial = await offer([typed, raw(2)])
  assert.deepEqual(initial.processors, ['f32'])
  assert.ok(room.ack('alice', await peer.ready(initial)))
  peer.tick(room.tick(1, 12))
  assert.deepEqual(decoded, ['f32', 'f32'])
  assert.equal(room.get('race'), 4)
  assert.equal(peer.get('race'), 4)
  room.finish()
  peer.finish()
  room.setPlayers([{ ...pilot, processors: [] }])
  const alternative = await offer([typed, raw(2)])
  assert.deepEqual(alternative.processors, [])
  assert.ok(room.ack('alice', await peer.ready(alternative)))
  peer.tick(room.tick(2, 13))
  assert.equal(peer.get('race'), 2)
  await assert.rejects(offer([typed]), /unavailable/)
  const legacy = fixture(t, undefined, { processors: [] })
  await assert.rejects(legacy.peer.ready(initial), /Missing match processor f32/)
  assert.equal(legacy.counts.size, 0)
})

test('compatibility traces processor requirements through parents, with legacy profiles left unrestricted', () => {
  const base = { requires: [], available: true, parent: null }
  const variant = {
    capability: 'float.v1',
    data: 0,
    assets: [{ id: 'speed', type: 'f32', size: 4, hash: 'f'.repeat(64) }],
  }
  const rows = [
    { ...base, id: 'speed', variants: [variant] },
    { ...base, id: 'road', parent: 'speed', variants: [{ ...variant, assets: [] }] },
  ]
  const profiles = [
    { ...pilot, role: 'client' },
    { id: 'node', role: 'server', capabilities: pilot.capabilities },
  ]
  const policy = { profiles, requirements: [{ roots: ['road'] }], at: 12 }
  assert.equal(checkCompatibility(rows, policy).ok, true)
  profiles[1].processors = []
  const { issues } = checkCompatibility(rows, policy)
  assert.equal(issues.length, 1)
  assert.deepEqual(issues[0].blocked, [{ id: 'speed', reason: 'processor' }])
  assert.deepEqual(issues[0].missingProcessors, ['f32'])
  assert.deepEqual(issues[0].profiles, ['node'])
  profiles[1].processors = ['invalid type']
  assert.throws(() => checkCompatibility(rows, policy), /processors/)
})
