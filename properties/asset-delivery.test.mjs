import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { mock } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { retryDelivery } from '@automata-pinata/stream'
import { objects } from '../spike/objects.mjs'
import { digest } from '../spike/plan.mjs'
import { property } from './seeds.mjs'

const idle = { objects: 0, bytes: 0, running: 0, queued: 0 }
property(
  'object leases isolate failed reads and late arrivals across same-digest eviction',
  async ({ int, pick }, trace) => {
    const size = int(3) ? 1 + int(128) : 65536 + int(512)
    const bytes = new Uint8Array(size).fill(int(255))
    const file = { hash: digest(bytes), size }
    const failures = []
    const store = objects({
      maxBytes: size,
      concurrency: 2,
      copy: true,
      onFailure(event) {
        failures.push(event)
        return Promise.reject(Error('diagnostic failed'))
      },
    })
    const borrowers = Array.from({ length: 2 + int(5) }, () => new AbortController())
    for (const error of ['throw', 'reject', 'truncated', 'corrupt']) {
      trace('shared ' + error + ' for ' + borrowers.length + ' owners')
      let calls = 0
      function broken() {
        calls++
        if (error === 'throw') throw Error('read threw')
        if (error === 'reject') return Promise.reject(Error('read rejected'))
        if (error === 'truncated') return bytes.subarray(1)
        const corrupt = bytes.slice()
        corrupt[int(size)] ^= 1
        return Promise.resolve(corrupt)
      }
      const receipts = await Promise.allSettled(
        borrowers.map((owner) => store.acquire([file, file], broken, owner.signal)),
      )
      assert.equal(calls, 1)
      for (const receipt of receipts) {
        assert.equal(receipt.status, 'rejected')
        assert.equal(receipt.reason, receipts[0].reason)
      }
      const invalid = error === 'truncated' || error === 'corrupt'
      assert.deepEqual(failures.splice(0), [
        { stage: invalid ? 'verify' : 'fetch', code: invalid ? 'integrity' : 'network', asset: file.hash },
      ])
      assert.deepEqual(store.stats(), idle)
    }
    trace('abandon a shared transfer one owner at a time')
    const pending = []
    const read = (hash, { signal, size }) => {
      const gate = Promise.withResolvers()
      pending.push({ hash, signal, size, ...gate })
      return gate.promise
    }
    trace('evict before the reader starts')
    const immediate = new AbortController()
    const evicted = store.acquire([file], read, immediate.signal)
    immediate.abort()
    await assert.rejects(evicted, (error) => error === immediate.signal.reason)
    assert.equal(pending.length, 0)
    assert.deepEqual(store.stats(), idle)

    const original = Promise.allSettled(borrowers.map((owner) => store.acquire([file], read, owner.signal)))
    await tick()
    assert.equal(pending.length, 1)
    assert.equal(pending[0].size, size)
    const cancelled = [...borrowers]
    while (cancelled.length) {
      cancelled.splice(int(cancelled.length), 1)[0].abort()
      assert.equal(pending[0].signal.aborted, !cancelled.length)
      assert.equal(store.stats().bytes, cancelled.length ? size : 0)
    }
    const fresh = Promise.all(borrowers.map(() => store.acquire([file], read)))
    await tick()
    assert.equal(pending.length, 2)
    assert.equal(store.stats().running, 2)
    for (const receipt of await original) assert.equal(receipt.reason?.name, 'AbortError')
    const late = pick(['fulfill', 'reject'])
    trace('settle replacement first and then ' + late + ' abandoned read')
    const source = bytes.slice()
    pending[1].resolve(source)
    const leases = await fresh
    source.fill(255)
    if (late === 'reject') pending[0].reject(Error('late transport failure'))
    else pending[0].resolve(bytes)
    await tick()
    assert.deepEqual(failures, [])
    assert.deepEqual(store.stats(), { objects: 1, bytes: size, running: 0, queued: 0 })
    const snapshot = leases[0].blobs.get(file.hash)
    assert.equal(digest(snapshot), file.hash)
    while (leases.length) {
      const lease = leases.splice(int(leases.length), 1)[0]
      assert.equal(lease.blobs.get(file.hash), snapshot)
      lease.release()
      lease.release()
      assert.equal(lease.blobs.size, 0)
      assert.equal(store.stats().bytes, leases.length ? size : 0)
    }
    assert.deepEqual(store.stats(), idle)
  },
)

property(
  'parallel delivery attempts respect jitter, hard retry caps, cancellation and absolute deadlines',
  async ({ int, pick }, trace) => {
    const jobs = []
    // Exercise both ends of the jitter window, then use the generated draws.
    const extremes = [0, 1 - Number.EPSILON]
    const jitter = mock.method(Math, 'random', () => extremes.shift() ?? int(65536) / 65536)
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 })
    try {
      const attemptLimit = 6 + int(4)
      // Every case stresses the same queue with both recoverable and terminal
      // transports. No sleep or dependency on the machine's clock.
      for (const kind of ['success', 'limit', 'abort', 'hung', 'invalid', 'deadline', 'abandon']) {
        const owner = new AbortController()
        const job = { kind, owner, calls: 0, progress: [], pending: Promise.withResolvers() }
        jobs.push(job)
        const error =
          kind === 'invalid'
            ? Object.assign(TypeError('invalid'), { reason: pick(['budget', 'integrity']), status: 503 })
            : pick([TypeError('offline'), ...[408, 429, 500, 503, 599].map((status) => ({ status }))])
        const good = 2 + int(attemptLimit - 1)
        const at = Date.now() + (kind === 'deadline' ? 50 : 60_000)
        Object.assign(job, { error, good, at })
        retryDelivery(
          (signal) => {
            job.calls++
            job.signal = signal
            if (kind === 'hung' || kind === 'abandon') return job.pending.promise
            if (kind === 'success' && job.calls === good) return 42
            if (int(2)) return Promise.reject(error)
            throw error
          },
          {
            signal: owner.signal,
            deadline: at,
            maxAttempts: attemptLimit,
            onProgress(progress) {
              job.progress.push({ ...progress, due: Date.now() + progress.delayMs })
              // An observer may fail or never settle. Neither can control the read.
              if (kind === 'success' && progress.attempt === 1) return new Promise(() => {})
              if (kind === 'limit' && progress.attempt === 1) throw Error('observer failed')
              if (int(2)) return Promise.reject(Error('observer rejected'))
            },
          },
        ).then(
          (x) => (job.value = x),
          (e) => (job.failure = e),
        )
      }
      await tick()
      const [success, limit, cancel, hung, invalid, deadline, abandon] = jobs
      assert.equal(invalid.failure, invalid.error)
      assert.deepEqual(invalid.progress, [])
      assert.equal(hung.calls, 1)
      trace('cancel during backoff and a read, then expire a shorter deadline')
      cancel.owner.abort()
      abandon.owner.abort()
      await tick()
      assert.equal(cancel.failure, cancel.owner.signal.reason)
      assert.equal(abandon.failure, abandon.owner.signal.reason)
      assert.equal(abandon.signal.aborted, true)
      const initial = jobs.flatMap((job) => job.progress.map(({ delayMs }) => delayMs))
      assert.equal(Math.min(...initial), 50)
      assert.equal(Math.max(...initial), 99)
      // Check actual retries against the advertised delays. A coarse clock jump
      // would miss a retry starting early, late or immediately.
      for (let i = 0; i < 2 * attemptLimit; i++) {
        const active = [success, limit].filter((job) => !job.failure && job.value === undefined)
        if (!active.length) break
        const due = active.map((job) => job.progress.at(-1)?.due)
        const calls = active.map((job) => job.calls)
        const next = Math.min(...due, deadline.failure ? Infinity : deadline.at)
        trace('advance to the next announced retry at ' + next)
        assert.ok(next >= Date.now())
        if (next > Date.now()) {
          mock.timers.tick(next - Date.now() - 1)
          await tick()
          assert.deepEqual(
            active.map((job) => job.calls),
            calls,
          )
        }
        mock.timers.tick(next - Date.now())
        await tick()
        for (const [j, job] of active.entries()) assert.equal(job.calls, calls[j] + Number(due[j] === next))
        if (next === deadline.at) assert.equal(deadline.failure?.name, 'TimeoutError')
      }
      assert.equal(deadline.calls, 1)
      assert.equal(success.calls, success.good)
      assert.equal(success.value, 42)
      assert.equal(limit.calls, attemptLimit)
      assert.equal(limit.failure, limit.error)
      assert.equal(cancel.calls, 1)
      for (const job of [success, limit]) {
        assert.equal(job.progress.length, job.calls - 1)
        for (const [i, { attempt, delayMs }] of job.progress.entries()) {
          const cap = Math.min(2000, 100 * 2 ** i)
          assert.equal(attempt, i + 1)
          assert.ok(
            Number.isInteger(delayMs) && delayMs >= cap / 2 && delayMs < cap,
            'out-of-range retry delay ' + delayMs,
          )
        }
      }
      trace('expire a reader which ignores cancellation and reject both late results')
      mock.timers.tick(hung.at - Date.now())
      await tick()
      assert.equal(hung.failure?.name, 'TimeoutError')
      assert.equal(hung.signal.aborted, true)
      assert.equal(success.signal.aborted, false)
      assert.equal(limit.signal.aborted, false)
      for (const job of jobs) assert.deepEqual(getEventListeners(job.signal, 'abort'), [])
      for (const job of pick([
        [hung, abandon],
        [abandon, hung],
      ])) {
        job.pending.reject(Error('late transport failure'))
        await tick()
        assert.equal(job.calls, 1)
        assert.deepEqual(job.progress, [])
        assert.equal(job.failure, job.signal.reason)
      }
      trace('complete a transport after its deadline but before the timer fires')
      const expires = Date.now() + 1 + int(500)
      let reads = 0
      await assert.rejects(
        retryDelivery(
          () => {
            reads++
            mock.timers.setTime(expires + int(5))
            return Uint8Array.of(1)
          },
          { deadline: expires },
        ),
        { name: 'TimeoutError' },
      )
      assert.equal(reads, 1)
    } finally {
      jitter.mock.restore()
      mock.timers.reset()
    }
  },
)
