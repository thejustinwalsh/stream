import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { stream } from '@automata-pinata/stream'
import { property } from './seeds.mjs'

// The oracle scans the visible and pending keys. It has no reference counts,
// revision cache, tickets or dirty list in common with the production pool.
property(
  'asset owners, stale completions and unload fences agree with live keys',
  async ({ int, pick }, trace) => {
    const starts = [],
      retired = [],
      entries = [],
      tickets = []
    const fence = Promise.withResolvers()
    const cleanup = Error('GPU cleanup failed')
    const resources = await stream({
      prepare(revision, signal) {
        const entry = entries[starts.length]
        starts.push({ revision, signal })
        if (entry.action === 'throw') throw entry.failure
        if (entry.action === 'reject') return Promise.reject(entry.failure)
        if (entry.action === 'empty') return undefined
        return entry.task.promise
      },
      async dispose(handle) {
        retired.push(handle)
        await fence.promise
        if (handle.id === 0) throw cleanup
      },
    })
    const owners = Array.from({ length: 3 }, () => {
      const life = new AbortController()
      const owner = { life, allow: true }
      owner.view = resources.view({ signal: life.signal, canSwap: () => owner.allow })
      return owner
    })
    const keys = owners.flatMap((owner) => ['mesh', 'music'].map((key) => ({ key, owner })))
    const referenced = (entry) => keys.some((k) => k.active === entry || k.next === entry)
    function forget(k) {
      if (k.next && !k.next.done) k.ticket.expected = false
      k.next = undefined
      k.remove = false
    }
    function finish(entry, failure) {
      entry.done = true
      entry.failed = failure
      for (const k of keys)
        if (k.next === entry) {
          k.ticket.expected = failure ?? true
          if (failure) k.next = undefined
        }
    }
    function request(k, revision, action = 'defer') {
      trace('request ' + revision + ' on key ' + keys.indexOf(k) + ' with ' + action)
      const pending = k.owner.view.prepare(k.key, revision)
      if (k.next?.revision === revision) {
        assert.equal(pending, k.ticket.pending)
        return
      }
      forget(k)
      const ticket = { pending }
      tickets.push(ticket)
      pending.then(
        (value) => (ticket.actual = value),
        (error) => (ticket.actual = error),
      )
      if (k.active?.revision === revision) {
        ticket.expected = true
        return
      }
      let entry = entries.find((e) => e.revision === revision && referenced(e))
      if (!entry) {
        const handle = { revision, id: entries.length }
        entry = {
          handle,
          revision,
          action,
          task: Promise.withResolvers(),
          failure: Error('load ' + handle.id),
        }
        entries.push(entry)
      }
      k.next = entry
      k.ticket = ticket
      if (entry.done) ticket.expected = true
      else if (action !== 'defer' && entry.action === action)
        finish(entry, action === 'empty' ? TypeError : entry.failure)
      return entry
    }
    function complete(entry, fail) {
      trace('settle generation ' + entry.handle.id + (fail ? ' with error' : ' successfully'))
      if (fail) entry.task.reject(entry.failure)
      else entry.task.resolve(entry.handle)
      finish(entry, fail ? entry.failure : undefined)
    }
    function commit(owner) {
      trace('commit view ' + owners.indexOf(owner) + ' allow=' + owner.allow)
      const expected = []
      for (const k of keys) {
        if (k.owner !== owner || (k.active && !owner.allow) || (!k.remove && !k.next?.done)) continue
        expected.push({ key: k.key, from: k.active?.revision ?? null, to: k.next?.revision ?? null })
        k.active = k.next
        forget(k)
      }
      const byKey = (a, b) => a.key.localeCompare(b.key)
      assert.deepEqual([...owner.view.commit()].sort(byKey), expected.sort(byKey))
    }
    function remove(k) {
      trace('remove key ' + keys.indexOf(k))
      forget(k)
      k.remove = !!k.active
      k.owner.view.remove(k.key)
    }
    function close(owner) {
      trace('cancel view ' + owners.indexOf(owner))
      for (const k of keys)
        if (k.owner === owner) {
          forget(k)
          k.active = undefined
        }
      owner.closed = true
      owner.life.abort()
      owner.view.dispose()
    }
    async function check() {
      for (const entry of entries) if (!referenced(entry) && !entry.done) entry.aborted = true
      await tick()
      assert.equal(starts.length, entries.length)
      for (const [i, entry] of entries.entries()) {
        assert.equal(starts[i].revision, entry.revision)
        assert.equal(starts[i].signal.aborted, !!(entry.aborted || entry.failed))
      }
      for (const { actual, expected } of tickets) {
        if (expected === TypeError) assert.ok(actual instanceof TypeError)
        else assert.equal(actual, expected)
      }
      for (const k of keys) {
        assert.equal(k.owner.view.get(k.key), k.active?.handle)
        assert.equal(k.owner.view.revision(k.key), k.active?.revision)
      }
      const released = entries.filter((e) => e.done && !e.failed && !referenced(e))
      assert.deepEqual(retired.map((h) => h.id).sort(), released.map((e) => e.handle.id).sort())
    }
    // Start with two borrowers. Drop their old generation and reacquire the
    // same revision before a non-cooperative loader resolves the old one.
    const old = request(keys[0], 'A')
    request(keys[2], 'A')
    await check()
    remove(keys[0])
    await check()
    remove(keys[2])
    await check()
    const next = request(keys[4], 'A')
    await check()
    complete(next, false)
    await check()
    commit(owners[2])
    complete(old, false)
    await check()
    // An abandoned read may also reject. It must never evict a newer
    // generation while a second owner is joining it.
    const stale = request(keys[0], 'B')
    await check()
    remove(keys[0])
    await check()
    const fresh = request(keys[2], 'B')
    await check()
    complete(stale, true)
    await check()
    request(keys[0], 'B')
    await check()
    complete(fresh, false)
    await check()
    for (let i = 0; i < 64; i++) {
      const key = pick(keys.filter((k) => !k.owner.closed))
      const pending = entries.filter((e) => !e.done)
      const n = int(10)
      if (i === 32) close(pick(owners))
      else if (n < 4)
        request(
          key,
          pick(['A', 'B', 'C', 'D']),
          pick(['defer', 'defer', 'defer', 'throw', 'reject', 'empty']),
        )
      else if (n < 7 && pending.length) complete(pick(pending), !int(3))
      else if (n === 7) remove(key)
      else {
        key.owner.allow = !!int(3)
        commit(key.owner)
      }
      await check()
    }
    trace('dispose while loads and asynchronous cleanup are outstanding')
    let outcome
    const closing = resources.dispose()
    closing.then(
      () => (outcome = true),
      (error) => (outcome = error),
    )
    assert.equal(resources.dispose(), closing)
    for (const k of keys) {
      forget(k)
      k.active = undefined
    }
    await check()
    for (const entry of entries.filter((e) => !e.done).reverse()) complete(entry, !!int(2))
    await check()
    assert.equal(outcome, undefined)
    fence.resolve()
    await tick()
    assert.ok(outcome instanceof AggregateError)
    assert.deepEqual(outcome.errors, [cleanup])
    assert.throws(() => resources.view(), /closed/)
  },
)
