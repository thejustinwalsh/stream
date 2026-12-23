import test from 'node:test'
import assert from 'node:assert/strict'
import { stream } from '@automata-pinata/stream'

const tick = () => new Promise((resolve) => setImmediate(resolve))
function deferredSource() {
  const loads = [],
    retired = []
  return {
    loads,
    retired,
    prepare(revision, signal) {
      const task = Promise.withResolvers()
      loads.push({ revision, signal, ...task })
      return task.promise
    },
    dispose(value) {
      retired.push(value)
    },
  }
}

test('A survives B ready then C failure, even when the first owner disappears', async () => {
  const source = deferredSource()
  const resources = await stream(source)
  const lifetime = new AbortController()
  const a = resources.view({ signal: lifetime.signal }),
    b = resources.view()
  const initial = b.prepare('west', 'A')
  await tick()
  source.loads[0].resolve('installed')
  await initial
  b.commit()
  const owner = a.prepare('east', 'B'),
    shared = b.prepare('west', 'B')
  await tick()
  assert.equal(source.loads.length, 2)
  lifetime.abort()
  assert.equal(await owner, false)
  assert.equal(source.loads[1].signal.aborted, false)
  source.loads[1].resolve('superseded')
  assert(await shared)
  const next = b.prepare('west', 'C')
  await tick()
  source.loads[2].reject(Error('bad digest'))
  await assert.rejects(next, /bad digest/)
  assert.deepEqual(b.commit(), [])
  assert.equal(a.get('east'), undefined)
  assert.equal(b.get('west'), 'installed')
  assert.equal(b.revision('west'), 'A')
  assert.deepEqual(source.retired, ['superseded'])
  await resources.dispose()
  assert.deepEqual(source.retired, ['superseded', 'installed'])
})

test('a late B1 cannot detach or install over B2 after a slot is reused', async () => {
  const source = deferredSource()
  const resources = await stream(source)
  const first = resources.view(),
    second = resources.view()
  const one = first.prepare('slot', 'B'),
    other = second.prepare('slot', 'B')
  assert.equal(first.prepare('slot', 'B'), one)
  await tick()
  first.remove('slot')
  assert.equal(await one, false)
  assert(!source.loads[0].signal.aborted)
  second.dispose()
  assert.equal(await other, false)
  assert(source.loads[0].signal.aborted)
  const next = first.prepare('slot', 'B')
  await tick()
  source.loads[0].resolve('stale')
  await tick()
  assert.deepEqual(first.commit(), [])
  source.loads[1].resolve('current')
  assert(await next)
  assert.deepEqual(first.commit(), [{ key: 'slot', from: null, to: 'B' }])
  assert.equal(first.get('slot'), 'current')
  await resources.dispose()
  assert.deepEqual(source.retired, ['stale', 'current'])
})

test('a race and free flight share A until C detail covers the entire group', async () => {
  const last = Promise.withResolvers()
  const retired = []
  const resources = await stream({
    async prepare(rev) {
      const [simulation, tier] = rev.split('/')
      const coverage = tier === 'full' ? await Promise.all([1, 2, last.promise]) : [0]
      return { simulation, tier, coverage, collision: simulation, rules: simulation }
    },
    dispose: ({ simulation, tier }) => retired.push(simulation + '/' + tier),
  })
  let clear = false
  const flight = resources.view({ canSwap: (_, old, next) => clear || old.simulation === next?.simulation })
  const race = resources.view()
  await Promise.all([flight.prepare('road', 'A/proxy'), race.prepare('road', 'A/proxy')])
  flight.commit()
  race.commit()
  assert.equal(flight.get('road'), race.get('road'))
  await flight.prepare('road', 'C/proxy')
  assert.deepEqual(flight.commit(), [])
  clear = true
  assert.equal(flight.commit()[0].from, 'A/proxy')
  clear = false
  const full = flight.prepare('road', 'C/full')
  await tick()
  assert.deepEqual(flight.commit(), [])
  assert.deepEqual(flight.get('road').coverage, [0])
  last.resolve(3)
  await full
  assert.equal(flight.commit()[0].to, 'C/full')
  assert.deepEqual(flight.get('road'), {
    simulation: 'C',
    tier: 'full',
    coverage: [1, 2, 3],
    collision: 'C',
    rules: 'C',
  })
  assert.equal(race.get('road').collision, 'A')
  await tick()
  assert.deepEqual(retired, ['C/proxy'])
  flight.remove('road')
  assert.deepEqual(flight.commit(), [])
  clear = true
  assert.deepEqual(flight.commit(), [{ key: 'road', from: 'C/full', to: null }])
  await resources.dispose()
  assert.deepEqual(retired, ['C/proxy', 'C/full', 'A/proxy'])
})

test('drain survives failed cleanup and waits for late successful uploads and fences', async () => {
  const source = deferredSource()
  const fence = Promise.withResolvers()
  const resources = await stream({
    ...source,
    async dispose(value) {
      source.retired.push(value)
      if (value === 1) throw Error('failed fence')
      await fence.promise
    },
  })
  const view = resources.view()
  const a = view.prepare('a', 'one'),
    b = view.prepare('b', 'two')
  await tick()
  source.loads[0].resolve(1)
  await a
  view.commit()
  const closing = resources.dispose()
  assert.equal(resources.dispose(), closing)
  assert.throws(() => resources.view(), /closed/)
  assert.equal(await b, false)
  source.loads[1].resolve(2)
  let settled = false
  const result = assert
    .rejects(closing, (e) => e instanceof AggregateError && e.errors[0].message === 'failed fence')
    .then(() => {
      settled = true
    })
  await tick()
  assert.deepEqual(source.retired, [1, 2])
  assert(!settled)
  fence.resolve()
  await result
})

test('vetoes and failed callbacks preserve the old view, and returning to A cancels B', async () => {
  const resources = await stream({ prepare: (r) => r })
  let unsafe = true
  const v = resources.view({
    canSwap(change) {
      if (unsafe && change.key === 'b') v.remove('a')
      return true
    },
  })
  for (const key of ['a', 'b']) await v.prepare(key, 'A')
  v.commit()
  for (const key of ['a', 'b']) await v.prepare(key, 'B')
  assert.throws(() => v.commit(), /mutate/)
  assert.equal(v.get('a'), 'A')
  unsafe = false
  assert(await v.prepare('a', 'A'))
  assert.deepEqual(v.commit(), [{ key: 'b', from: 'A', to: 'B' }])
  await resources.dispose()
})

test('overflow processes complete rows across four batches and no-op commits do no work', async () => {
  let loads = 0
  const resources = await stream({
    prepare: (r) => {
      loads++
      return r
    },
  })
  const view = resources.view()
  await Promise.all(Array.from({ length: 1024 }, (_, i) => view.prepare(String(i), 'one')))
  assert.equal(loads, 1)
  assert.equal(view.commit().length, 1024)
  assert.equal(view.commit(), view.commit())
  const items = new Set()
  view.each((_, key) => {
    items.add(key)
  })
  assert.equal(items.size, 1024)
  await resources.dispose()
})

test('undefined cannot be installed, and a failed revision can be retried', async () => {
  let good = false
  const resources = await stream({ prepare: () => (good ? 0 : undefined) })
  const v = resources.view()
  await assert.rejects(v.prepare('key', 'r'), /undefined/)
  good = true
  await v.prepare('key', 'r')
  v.commit()
  assert.equal(v.get('key'), 0)
  await resources.dispose()
})

for (const how of ['dispose', 'abort']) {
  test('a swap callback can ' + how + ' its own view without releasing another owner', async () => {
    const retired = []
    const resources = await stream({
      prepare: (revision) => ({ revision }),
      dispose: (value) => retired.push(value.revision),
    })
    const owner = new AbortController()
    const first = resources.view({
      signal: owner.signal,
      canSwap() {
        if (how === 'abort') owner.abort()
        else first.dispose()
        return true
      },
    })
    const second = resources.view()
    try {
      await Promise.all([first.prepare('track', 'A'), second.prepare('track', 'A')])
      first.commit()
      second.commit()
      const shared = first.get('track')
      assert.equal(second.get('track'), shared)
      await first.prepare('track', 'B')
      const changes = first.commit()
      await tick()
      assert.deepEqual(retired, ['B'])
      assert.deepEqual(changes, [])
      assert.equal(first.get('track'), undefined)
      assert.equal(second.get('track'), shared)
      assert.equal(second.revision('track'), 'A')
    } finally {
      await resources.dispose()
    }
    assert.deepEqual(retired, ['B', 'A'])
  })
}
