import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { bindReact, createScope } from '@automata-pinata/stream/live'

const cancelled = { name: 'AbortError' }

test('an observer arriving after publication reads now, without a load, replay or suspension', () => {
  const scope = createScope({ start: () => assert.fail('unexpected demand') })
  scope.publish('planet', 64)
  scope.publish('planet', 65)
  const state = scope.peek('planet')
  assert.equal(state.status, 'ready')
  const { useLive } = bindReact({
    use: () => assert.fail('already installed'),
    useSyncExternalStore: (_, read) => read(),
  })
  assert.equal(useLive(state.live), 65)
})

// A loader that deliberately ignores cancellation until the test settles it.
function delayed(options) {
  const jobs = []
  const scope = createScope({
    ...options,
    start(_, signal) {
      const job = Promise.withResolvers()
      jobs.push({ ...job, signal })
      return job.promise
    },
  })
  return { scope, jobs }
}

test('a cold request starts once, and React sees the same native promise and store across commits', async () => {
  const { scope, jobs } = delayed()
  assert.equal(scope.peek('road').status, 'idle')
  assert.equal(jobs.length, 0)
  const source = scope.request('road')
  assert.equal(Object.getPrototypeOf(source), Promise.prototype)
  assert.equal(scope.request('road'), source)
  assert.equal(scope.peek('road').status, 'pending')
  assert.equal(jobs.length, 1)

  // React may instrument this particular promise. Readiness belongs to the scope.
  source.status = 'pending'
  const initial = Object.freeze({ revision: 1 })
  jobs[0].resolve(initial)
  const live = await source
  assert.equal(scope.peek('road').live, live)
  assert.equal(source.status, 'pending')
  const server = () => initial
  const { useLive } = bindReact({
    use(promise) {
      assert.equal(promise, source)
      return live
    },
    useSyncExternalStore(subscribe, read, hydrate) {
      assert.equal(subscribe, live.subscribe)
      assert.equal(read, live.read)
      assert.equal(hydrate, server)
      return read()
    },
  })
  assert.equal(useLive(source, server), initial)
  const next = Object.freeze({ revision: 2 })
  scope.publish('road', next)
  assert.equal(useLive(scope.request('road'), server), next)
  assert.equal(jobs.length, 1)
})

test('reacquiring a key during cancellation ignores a result queued just before removal', async () => {
  const { scope, jobs } = delayed()
  const first = scope.request('a')
  const other = scope.request('b')
  let second
  jobs[0].signal.addEventListener('abort', () => {
    second = scope.request('a')
  })
  jobs[0].resolve('stale')
  scope.remove('a')
  assert.equal(scope.request('a'), second)
  assert.notEqual(second, first)
  await assert.rejects(first, cancelled)
  assert.ok(jobs[0].signal.aborted)
  assert.equal(jobs[1].signal.aborted, false)
  assert.equal(scope.peek('a').status, 'pending')
  jobs[2].resolve('new')
  const live = await second
  assert.equal(live.read(), 'new')
  scope.remove('a')
  scope.publish('a', 'primed')
  assert.throws(live.read, cancelled)
  assert.throws(() => live.subscribe(() => {}), cancelled)
  assert.equal((await scope.request('a')).read(), 'primed')
  assert.equal(jobs.length, 3)
  jobs[1].resolve('independent')
  assert.equal((await other).read(), 'independent')
})

test('manual publication recovers a failed first request without reviving its rejected promise', async () => {
  const scope = createScope()
  const attempt = scope.request('road')
  const failure = Error('No matching road')
  scope.fail('road', failure)
  scope.publish('road', 1)
  const recovery = scope.request('road')
  await assert.rejects(attempt, (error) => error === failure)
  assert.equal((await recovery).read(), 1)
  assert.equal(scope.request('road'), recovery)
})

test('a rejected attempt stays rejected, while a failed refresh leaves the last commit readable', async () => {
  const failure = Error('Missing road')
  const scope = createScope({
    start() {
      throw failure
    },
  })
  const attempt = scope.request('road')
  await assert.rejects(attempt, (error) => error === failure)
  assert.deepEqual(scope.peek('road'), { status: 'failed', error: failure })
  assert.equal(scope.request('road'), attempt)

  scope.publish('road', 1)
  const recovered = scope.request('road')
  assert.notEqual(recovered, attempt)
  const live = await recovered
  const seen = []
  live.subscribe(() => seen.push(live.read()))
  scope.fail('road', Error('Bad replacement'))
  assert.equal(scope.request('road'), recovered)
  assert.equal(live.read(), 1)
  assert.deepEqual(seen, [])
  scope.publish('road', 2)
  assert.deepEqual(seen, [2])
})

test('a host commit wins over a late rejection, including a reentrant request from the abort handler', async () => {
  const { scope, jobs } = delayed()
  const source = scope.request('road')
  let nested
  jobs[0].signal.addEventListener('abort', () => {
    nested = scope.request('road')
  })
  scope.publish('road', 42)
  assert.equal(nested, source)
  jobs[0].reject(Error('Late load failure'))
  const live = await source
  assert.equal(live.read(), 42)
  assert.equal(scope.peek('road').live, live)
  assert.equal(jobs.length, 1)
})

test('publication switches every root before any subscriber or abort handler runs', async () => {
  const { scope, jobs } = delayed()
  scope.publishAll([
    ['keep', 1],
    ['drop', 2],
  ])
  const kept = scope.peek('keep').live
  const dropped = scope.peek('drop').live
  const incoming = scope.request('incoming')
  const cancelledLoad = scope.request('cancelled')
  const observations = []
  function observe() {
    observations.push([
      kept.read(),
      scope.peek('incoming').live.read(),
      scope.peek('drop').status,
      scope.peek('cancelled').status,
    ])
  }
  kept.subscribe(observe)
  dropped.subscribe(observe)
  for (const { signal } of jobs) signal.addEventListener('abort', observe)
  scope.publishAll([
    ['keep', 3],
    ['incoming', 4],
  ])
  assert.deepEqual(observations, Array(4).fill([3, 4, 'idle', 'idle']))
  assert.equal(scope.peek('keep').live, kept)
  assert.throws(dropped.read, cancelled)
  assert.equal((await incoming).read(), 4)
  await assert.rejects(cancelledLoad, cancelled)

  assert.throws(
    () =>
      scope.publishAll([
        ['keep', 5],
        ['keep', 6],
      ]),
    /Duplicate/,
  )
  scope.publishAll([
    ['keep', 3],
    ['incoming', 4],
  ])
  assert.equal(kept.read(), 3)
  assert.equal(scope.request('incoming'), incoming)
  assert.equal(observations.length, 4)
})

test('listeners may unsubscribe, add observers and throw without corrupting delivery', () => {
  const seen = []
  const scope = createScope({
    onError(error) {
      seen.push(error.message)
      throw Error('Reporter unavailable')
    },
  })
  scope.publish('road', 0)
  const live = scope.peek('road').live
  const stop = live.subscribe(() => {
    stop()
    skip()
    live.subscribe(() => seen.push('new'))
    throw Error('Observer failed')
  })
  const skip = live.subscribe(() => seen.push('skipped'))
  live.subscribe(() => seen.push(live.read()))
  scope.publish('road', 1)
  assert.deepEqual(seen, ['Observer failed', 1])
  scope.publish('road', 2)
  assert.deepEqual(seen, ['Observer failed', 1, 2, 'new'])
})

test('owner cancellation closes all keys together and prevents new requests or late publication', async () => {
  const owner = new AbortController()
  const { scope, jobs } = delayed({ signal: owner.signal })
  scope.publish('live', 1)
  const live = scope.peek('live').live
  const waiting = scope.request('cold')
  const seen = []
  live.subscribe(() => seen.push(scope.peek('cold').status))
  owner.abort()
  scope.dispose()
  assert.deepEqual(seen, ['closed'])
  assert.equal(getEventListeners(owner.signal, 'abort').length, 0)
  assert.ok(jobs[0].signal.aborted)
  await assert.rejects(waiting, cancelled)
  jobs[0].resolve(2)
  await jobs[0].promise
  assert.equal(scope.peek('cold').status, 'closed')
  assert.throws(live.read, cancelled)
  assert.throws(() => scope.publish('live', 2), cancelled)
  const late = scope.request('new')
  assert.equal(late, scope.request('new'))
  await assert.rejects(late, cancelled)
  assert.equal(jobs.length, 1)
  const closed = delayed({ signal: owner.signal })
  await assert.rejects(closed.scope.request('new'), cancelled)
  assert.equal(closed.jobs.length, 0)
})
