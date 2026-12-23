import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { mock } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createAssetPool } from '@automata-pinata/stream'
import { property } from './seeds.mjs'

property(
  'a reentrant worker factory can cancel its borrow or close a full pool before returning',
  async ({ int }, trace) => {
    for (const close of [false, true]) {
      const size = 1 + int(4)
      const maxQueued = 1 + int(4)
      const capacity = size + maxQueued
      const owner = new AbortController()
      const posted = []
      const workers = []
      const nested = []
      let starting = true
      const pool = createAssetPool({
        size,
        maxQueued,
        createWorker() {
          const worker = {
            terminated: 0,
            postMessage({ type, id }) {
              posted.push(type)
              queueMicrotask(() => this.onmessage({ data: { id, ok: true, value: type } }))
            },
            terminate() {
              this.terminated++
            },
          }
          workers.push(worker)
          if (starting) {
            starting = false
            for (let i = 1; i <= capacity; i++) nested.push(submit('job' + i))
            if (close) pool.dispose()
            else owner.abort(Error('cancel startup'))
          }
          return worker
        },
      })
      function submit(type, signal = new AbortController().signal) {
        return pool.prepare(type, Uint8Array.of(1), signal).catch((error) => error.message)
      }
      trace((close ? 'dispose' : 'abort') + ' with ' + capacity + ' nested submissions')
      try {
        const first = submit('first', owner.signal)
        assert.equal(nested.length, capacity)
        const admitted = Array.from({ length: capacity - 1 }, (_, i) => 'job' + (i + 1))
        const results = await Promise.all([first, ...nested])
        assert.deepEqual(posted, close ? [] : admitted)
        assert.deepEqual(results, [
          close ? 'Asset pool disposed' : 'cancel startup',
          ...admitted.map((name) => (close ? 'Asset pool disposed' : name)),
          'Asset queue full',
        ])
        assert.equal(getEventListeners(owner.signal, 'abort').length, 0)
        assert.equal(workers.length, close ? 1 : size)
        assert.deepEqual(pool.stats(), { workers: close ? 0 : size, running: 0, queued: 0 })
        if (close) assert.equal(workers[0].terminated, 1)
        else assert.equal(await submit('fresh'), 'fresh')
      } finally {
        pool.dispose()
      }
      for (const worker of workers) assert.equal(worker.terminated, 1)
    }
  },
)

property(
  'worker schedules honor FIFO across crashes, decode failures, timeouts and aborts',
  async ({ int, pick }, trace) => {
    const size = 1 + int(4),
      maxQueued = 1 + int(5)
    const workers = [],
      posted = [],
      expected = [],
      waiting = [],
      active = [],
      jobs = []
    const pool = createAssetPool({
      size,
      maxQueued,
      timeoutMs: 100,
      createWorker() {
        const worker = {
          terminated: 0,
          postMessage(message, transfer) {
            const { type, buffer, id } = structuredClone(message, { transfer })
            posted.push([type, ...new Uint8Array(buffer)])
            this.id = id
            this.type = type
          },
          terminate() {
            this.terminated++
          },
        }
        workers.push(worker)
        return worker
      },
    })
    function dispatch() {
      while (waiting.length && active.length < size) {
        const job = waiting.shift()
        expected.push([job.type, job.byte])
        active.push(job)
      }
    }
    function submit() {
      const job = { type: 'job' + jobs.length, byte: int(256), abort: new AbortController() }
      jobs.push(job)
      trace('submit ' + job.type)
      const bytes = Uint8Array.of(8, job.byte, 9)
      job.source = bytes
      pool.prepare(job.type, bytes.subarray(1, 2), job.abort.signal).then(
        (value) => (job.actual = value),
        (error) => (job.actual = error.message),
      )
      if (active.length === size && waiting.length === maxQueued) job.expected = 'Asset queue full'
      else waiting.push(job)
      dispatch()
    }
    function cancel(job) {
      trace('cancel ' + job.type)
      const list = active.includes(job) ? active : waiting
      list.splice(list.indexOf(job), 1)
      job.expected = 'cancel ' + job.type
      job.abort.abort(Error(job.expected))
      dispatch()
    }
    function respond(job, outcome) {
      trace(outcome + ' on ' + job.type)
      const worker = workers.find((w) => !w.terminated && w.type === job.type)
      assert.ok(worker)
      const { id } = worker
      active.splice(active.indexOf(job), 1)
      if (outcome === 'crash') worker.onerror({ message: outcome, preventDefault() {} })
      else if (outcome === 'unreadable') worker.onmessageerror()
      else worker.onmessage({ data: { id, ok: outcome === 'ok', value: job.byte, error: outcome } })
      job.expected =
        outcome === 'ok' ? job.byte : outcome === 'unreadable' ? 'Unreadable asset worker response' : outcome
      assert.equal(worker.terminated, Number(['crash', 'unreadable'].includes(outcome)))
      // A previous delivery may already be in the event queue on this worker.
      worker.onmessage({ data: { id, ok: true, value: 'stale' } })
      dispatch()
    }
    let capacity
    async function check() {
      await tick()
      assert.deepEqual(posted, expected)
      const live = workers.filter((w) => !w.terminated).length
      assert.ok(live <= size)
      assert.deepEqual(pool.stats(), { workers: live, running: active.length, queued: waiting.length })
      const blocked = pool.whenFull()
      assert.equal(!!blocked, active.length === size)
      if (capacity) {
        // A queued job can take the released slot before observers run.
        // Compare job identities, even when the pool is still full.
        const released = capacity.jobs.some((job) => !active.includes(job))
        assert.deepEqual(capacity.notified, released ? ['a', 'b'] : [])
        assert.equal(blocked === capacity.blocked, !released)
        if (released) capacity = undefined
      }
      if (blocked && !capacity) {
        const notified = []
        capacity = { jobs: [...active], blocked, notified }
        for (const owner of ['a', 'b']) {
          assert.equal(pool.whenFull(), blocked)
          blocked.then(() => notified.push(owner))
        }
      }
      for (const job of jobs) {
        assert.equal(job.actual, job.expected, job.type)
        assert.deepEqual([...job.source], [8, job.byte, 9])
        assert.equal(getEventListeners(job.abort.signal, 'abort').length, Number(job.expected === undefined))
      }
    }
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      for (let i = 0; i < size + maxQueued + 1; i++) submit()
      await check()
      cancel(pick(waiting))
      await check()
      cancel(pick(active))
      await check()
      for (let i = 0; i < 42; i++) {
        const action = int(9)
        if (!active.length || action < 4) submit()
        else if (action === 4) cancel(pick([...waiting, ...active]))
        else if (action === 5) {
          trace('expire current worker generation')
          for (const job of active.splice(0)) job.expected = 'Asset preparation timed out'
          mock.timers.tick(100)
          dispatch()
        } else respond(pick(active), pick(['crash', 'unreadable', 'ok', 'decode']))
        await check()
      }
      trace('dispose a full queue and deliver late worker responses')
      for (let i = 0; i < size + maxQueued; i++) submit()
      await check()
      for (const job of [...active.splice(0), ...waiting.splice(0)]) job.expected = 'Asset pool disposed'
      pool.dispose()
      pool.dispose()
      for (const worker of workers) {
        assert.equal(worker.terminated, 1)
        worker.onmessage({ data: { id: worker.id, ok: true, value: 'late' } })
      }
      await check()
      await assert.rejects(pool.prepare('next', Uint8Array.of(1), new AbortController().signal), /disposed/)
    } finally {
      pool.dispose()
      mock.timers.reset()
    }
  },
)
