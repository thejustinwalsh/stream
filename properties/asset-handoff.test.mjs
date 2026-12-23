import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { assetStage } from '../dist/asset-stage.js'
import { objects } from '../spike/objects.mjs'
import { digest } from '../spike/plan.mjs'
import { property } from './seeds.mjs'

property('cancellation can never deliver a cleared lease to a borrower', async ({ int }, trace) => {
  // The same batch is requested at both SDK boundaries. One file succeeds and
  // another fails. The first has independent owners who must still get it.
  const bytes = [Uint8Array.of(0, int(256)), Uint8Array.of(1, int(256))]
  const files = bytes.map((data) => ({ type: 'json', hash: digest(data), size: data.length }))
  const inputs = new Map(files.map(({ hash }, i) => [hash, bytes[i]]))
  for (const decode of [false, true]) {
    const gates = files.map(() => Promise.withResolvers())
    const starts = []
    const load = (data) => {
      starts.push(data[0])
      return gates[data[0]].promise
    }
    const store = objects({ maxBytes: 4 })
    const stage = assetStage({ parallelism: 2, prepare: (_, data) => load(data) })
    const actors = []
    function request(both, cancelAt) {
      const owner = new AbortController()
      const actor = { both, cancelAt, owner }
      actors.push(actor)
      const demand = both ? files : [files[0]]
      const task = decode
        ? stage.acquire(demand, inputs, owner.signal)
        : store.acquire(demand, (hash) => load(inputs.get(hash)), owner.signal)
      task.then(
        (lease) => (actor.lease = lease),
        (error) => (actor.error = error),
      )
    }

    const empty = decode && !!int(2)
    const failure = Error('read or decode failed')
    const goodAt = int(6)
    const badAt = int(6)
    const result = decode ? null : bytes[0] // null is a valid JSON result
    trace(`${decode ? 'decode' : 'fetch'} success at ${goodAt}, ${empty ? 'empty' : 'failure'} at ${badAt}`)
    request(false)
    request(true)
    // Sweep cancellation through the promise reactions on both sides of
    // handoff. No assumption about which internal microtask wins is needed.
    for (let i = 0; i <= 10; i++) {
      request(false, goodAt + i)
      request(true, badAt + i)
    }
    await tick()
    assert.deepEqual(starts, [0, 1])
    for (let i = 0; i <= 15; i++) {
      if (i === goodAt) gates[0].resolve(result)
      if (i === badAt) {
        if (empty) gates[1].resolve(undefined)
        else gates[1].reject(failure)
      }
      for (const actor of actors) if (i === actor.cancelAt) actor.owner.abort()
      await Promise.resolve()
    }
    await tick()
    for (const { both, cancelAt, owner, error, lease } of actors) {
      trace(`${decode ? 'decode' : 'fetch'} ${both ? 'batch' : 'single'} cancelled at ${cancelAt}`)
      assert.deepEqual(getEventListeners(owner.signal, 'abort'), [])
      if (owner.signal.aborted && error === owner.signal.reason) continue
      if (both) {
        if (empty) assert.match(error?.message ?? '', /Empty prepared asset/)
        else assert.equal(error, failure)
      } else {
        assert.ok(lease)
        owner.abort()
        assert.equal(decode ? lease.get(files[0]) : lease.blobs.get(files[0].hash), result)
        lease.release()
      }
    }
    assert.deepEqual(store.stats(), { bytes: 0, objects: 0, running: 0, queued: 0 })
    stage.dispose()
  }
})
