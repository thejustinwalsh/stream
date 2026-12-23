import assert from 'node:assert/strict'
import { setImmediate as drain } from 'node:timers/promises'
import { createScope } from '@automata-pinata/stream/live'
import { property } from './seeds.mjs'

const keys = ['road', 'lamp', 'gate', 'map']
const values = [undefined, null, false, 0, -0, NaN, Object.freeze({ n: 1 }), Object.freeze({ n: 1 })]
const cancelled = { name: 'AbortError' }

// The reference state is a table of current values plus the expected outcome
// of each requested lifetime. The actual loader may finish after cancellation.
property(
  'scope lifetimes agree with the model across interleaved completions',
  async ({ pick, int }, trace) => {
    const jobs = []
    const errors = []
    const notifications = []
    const owner = new AbortController()
    const scope = createScope({
      signal: owner.signal,
      onError: (error) => errors.push(error),
      start(key, signal) {
        const job = Promise.withResolvers()
        jobs.push({ ...job, key, signal })
        return job.promise
      },
    })
    const model = new Map()
    const seen = new WeakSet()
    let closed = false

    function request(key) {
      const entry = model.get(key)
      const count = jobs.length
      const promise = scope.request(key)
      assert.equal(jobs.length, count + Number(!entry))
      assert.equal(scope.request(key), promise)
      if (entry?.promise) {
        assert.equal(promise, entry.promise)
        return
      }
      assert.ok(!seen.has(promise), 'a new lifetime needs a new promise')
      seen.add(promise)
      const result = {}
      promise.then(
        (live) => {
          result.live = live
        },
        (error) => {
          result.error = error
        },
      )
      const current = entry ?? { status: 'pending', job: jobs.at(-1) }
      model.set(key, { ...current, promise, result })
    }

    function publish(key, value) {
      const old = model.get(key)
      const keep = old?.status === 'failed' ? undefined : old
      model.set(key, { ...keep, status: 'ready', value })
    }

    function fail(key, error) {
      const old = model.get(key)
      if (!old || old.status === 'pending') model.set(key, { ...old, status: 'failed', error })
    }

    function observe(key) {
      notifications.push({
        key,
        states: keys.map((id) => {
          const state = scope.peek(id)
          return state.status === 'ready' ? [state.status, state.live.read()] : [state.status]
        }),
      })
    }

    function check(previous, finished) {
      const changes = []
      const states = []
      for (const key of keys) {
        const old = previous.get(key)
        const expected = model.get(key)
        const status = closed ? 'closed' : (expected?.status ?? 'idle')
        states.push(status === 'ready' ? [status, expected.value] : [status])
        const state = scope.peek(key)
        assert.equal(state.status, status, key)
        if (old?.status === 'pending' && old.job !== finished && status !== 'pending') {
          assert.ok(old.job.signal.aborted, 'orphaned load for ' + key)
          if (!expected) assert.equal(old.result.error?.name, 'AbortError')
        }
        if (old?.status === 'ready') {
          if (status !== 'ready') assert.throws(old.live.read, cancelled)
          if (status !== 'ready' || !Object.is(old.value, expected.value)) changes.push(key)
        }
        if (!expected) continue
        if (expected.promise) assert.equal(scope.request(key), expected.promise)
        if (status === 'pending') {
          assert.equal(expected.job.signal.aborted, false)
          assert.deepEqual(expected.result, {})
        } else if (status === 'failed') {
          assert.equal(state.error, expected.error)
          if (expected.result) assert.equal(expected.result.error, expected.error)
        } else {
          if (expected.live) assert.equal(state.live, expected.live)
          else {
            expected.live = state.live
            state.live.subscribe(() => observe(key))
          }
          if (expected.result) assert.equal(expected.result.live, state.live)
          assert.equal(state.live.read(), expected.value)
        }
      }
      assert.deepEqual(errors, [])
      assert.deepEqual(notifications.map(({ key }) => key).sort(), changes.sort())
      for (const event of notifications) assert.deepEqual(event.states, states)
      notifications.length = 0
    }

    for (let step = 0; step <= 96; step++) {
      const previous = new Map(model)
      const key = pick(keys)
      const value = pick(values)
      const error = Error('load ' + step)
      const action =
        step === 96
          ? 'close'
          : pick(['request', 'request', 'publish', 'batch', 'fail', 'remove', 'finish', 'finish'])
      trace('step ' + step + ' ' + action + ' ' + key)
      let finished
      if (action === 'request' || (action === 'finish' && !jobs.length)) request(key)
      else if (action === 'finish') {
        ;[finished] = jobs.splice(int(jobs.length), 1)
        const entry = model.get(finished.key)
        const active = entry?.status === 'pending' && entry.job === finished
        if (int(2)) {
          finished.resolve(value)
          if (active) publish(finished.key, value)
        } else {
          finished.reject(error)
          if (active) fail(finished.key, error)
        }
      } else if (action === 'publish') {
        scope.publish(key, value)
        publish(key, value)
      } else if (action === 'batch') {
        const batch = keys.filter(() => int(2)).map((id) => [id, pick(values)])
        scope.publishAll(batch)
        for (const id of keys) if (!batch.some(([name]) => name === id)) model.delete(id)
        for (const [id, item] of batch) publish(id, item)
      } else if (action === 'fail') {
        scope.fail(key, error)
        fail(key, error)
      } else if (action === 'remove') {
        scope.remove(key)
        model.delete(key)
      } else {
        if (int(2)) owner.abort()
        else scope.dispose()
        model.clear()
        closed = true
        for (const job of jobs) job.resolve(value)
      }
      await drain()
      check(previous, finished)
    }
    scope.dispose()
    const late = scope.request('late')
    assert.equal(scope.request('late'), late)
    await assert.rejects(late, cancelled)
  },
)
