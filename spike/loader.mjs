// One watch names a complete activation unit. The game supplies its clock,
// storage reader and safe boundaries. No file list or per-feature timer.
import { stream } from '../dist/runtime.js'
import { errorObserver, reportFailure } from '../dist/failures.js'
import { select, verifyPlan } from './plan.mjs'
import { releaseHead } from './release.mjs'
import { objects } from './objects.mjs'

const idle = Object.freeze([])

function source(release, onFailure, previous) {
  let stage = 'head'
  try {
    const { head: value, read } = release
    const head = value === undefined ? undefined : releaseHead(value)
    if (previous) {
      // Legacy heads can be opened and retried, but only a sequenced
      // publication can supersede one. Never drop an installed head.
      const before = previous.sequence ?? 0
      const after = head?.sequence ?? 0
      if (
        !head ||
        after < before ||
        (after === before && (previous.hash !== head.hash || previous.revision !== head.revision))
      )
        throw Error('Stale or conflicting Stream sequence')
    }
    stage = 'plan'
    const plan = structuredClone(release.plan)
    if (!verifyPlan(plan) || typeof read !== 'function') throw Error('Invalid Stream source')
    if (head && head.revision !== plan.revision) throw Error('Plan revision mismatch')
    return { head, plan, read, groups: new Map(plan.groups.map((g) => [g.id, g])) }
  } catch (error) {
    reportFailure(onFailure, error, { stage, code: 'invalid' })
    throw error
  }
}

function resolve(input, key, owner) {
  const plan = select(input.plan, [key])
  let start = owner?.start ?? -Infinity,
    end = owner?.end ?? Infinity
  for (const g of plan.groups) {
    start = Math.max(start, g.start ?? -Infinity)
    end = Math.min(end, g.end ?? Infinity)
  }
  if (start >= end) throw Error(key + ': dependencies have no common activation window')
  const root = plan.groups.find((g) => g.id === key)
  // Track the catalog revision separately from this dependency closure's digest.
  return {
    plan,
    start,
    end,
    boundary: root.activate,
    read: input.read,
    optional: !!owner,
    revision: input.plan.revision,
  }
}

const live = (item, t) => item && item.start <= t && t < item.end

export async function loader(
  release,
  {
    now = Date.now,
    preloadMs = 0,
    maxBytes = 32 * 1024 * 1024,
    concurrency = 3,
    auto = true,
    allowMissing = false,
    onError: observer,
    onFailure,
    prepare,
    retire,
    canActivate,
    publish,
  } = {},
) {
  if (!Number.isSafeInteger(preloadMs) || preloadMs < 0) throw Error('Invalid preload time')
  const onError = errorObserver(observer)
  let input = source(release, onFailure)
  let roots = new Set()
  const cache = objects({ maxBytes, concurrency, onFailure, copy: true })
  const watched = new Map()
  const staging = new Map()
  let closed = false,
    timer,
    lastClock = -Infinity,
    wake = Infinity
  const dirty = { nextFrame: new Set(), nextHeat: new Set() }
  // A later host write can throw after earlier slots have changed. Preserve
  // those changes until the same boundary successfully returns to its caller.
  const unreported = { nextFrame: [], nextHeat: [] }
  const pool = await stream({
    async prepare(id, signal) {
      const {
        key,
        afterRequired,
        target: { plan, read, revision, optional },
      } = staging.get(id)
      if (afterRequired) {
        await afterRequired
        signal.throwIfAborted()
      }
      const context = onFailure && { revision, feature: key, optional }
      const lease = await cache.acquire(
        plan.groups.flatMap((g) => g.assets),
        read,
        signal,
        context,
      )
      try {
        const value = await prepare?.({ key, plan, blobs: lease.blobs }, signal, lease.release)
        return {
          handle: { plan, blobs: lease.blobs, value, revision, optional },
          release: lease.release,
          context,
        }
      } catch (error) {
        lease.release()
        reportFailure(onFailure, error, { ...context, stage: 'decode', code: 'exception' }, signal)
        throw error
      }
    },
    async dispose({ handle, release, context }) {
      try {
        await retire?.(handle)
      } catch (error) {
        reportFailure(onFailure, error, { ...context, stage: 'retire', code: 'exception' })
        throw error
      } finally {
        release()
      }
    },
  }).catch((error) => {
    reportFailure(onFailure, error, { revision: input.plan.revision, stage: 'runtime', code: 'exception' })
    throw error
  })

  function cancel(slot) {
    // A host may have installed the value *before* throwing. Keep its view
    // until a successful publication establishes what the world now owns.
    if (slot.pending !== slot.failed?.candidate) slot.pending?.view.dispose()
    slot.pending = undefined
  }

  function stage(slot, afterRequired) {
    const target = slot.target
    const id = target.plan.revision
    if (slot.pending?.id === id) {
      slot.pending.target = target
      return slot.pending.ready
    }
    const view = pool.view()
    const next = { id, key: slot.key, view, target, afterRequired }
    slot.pending = next
    staging.set(id, next)
    next.ready = view
      .prepare(slot.key, id)
      .then((ok) => {
        if (!ok || slot.pending !== next) return
        next.loaded = true
        dirty[slot.boundary].add(slot)
      })
      .catch((error) => {
        if (slot.pending !== next) return
        cancel(slot)
        if (target.optional) {
          onError(error, slot.key)
          return
        }
        throw error
      })
      .finally(() => {
        if (staging.get(id) === next) staging.delete(id)
      })
    return next.ready
  }

  function check() {
    if (closed) throw Error('Loader closed')
  }

  // Only set a timer for the next edge. Missed wakeups (e.g. a background
  // tab) are caught synchronously by the next frame or heat boundary.
  function sync() {
    check()
    clearTimeout(timer)
    const time = now()
    lastClock = time
    const jobs = []
    const optional = []
    let admitting = false
    wake = Infinity
    const schedule = (edge) => {
      if (edge > time) wake = Math.min(wake, edge)
    }
    for (const slot of watched.values()) {
      const { target, active } = slot
      dirty[slot.boundary].add(slot)
      if (active) schedule(active.target.end)
      if (target) {
        schedule(target.start - preloadMs)
        schedule(target.start)
        schedule(target.end)
      }
      if (
        !target ||
        time < target.start - preloadMs ||
        time >= target.end ||
        active?.id === target.plan.revision
      ) {
        cancel(slot)
        if (active && active.id === target?.plan.revision) active.target = target
        continue
      }
      if (slot.pending?.id !== target.plan.revision) cancel(slot)
      if (target.optional) optional.push(slot)
      else {
        if (!slot.pending) admitting = true
        jobs.push(stage(slot))
      }
    }
    // Admit required assets first. A hanging companion must never become
    // part of the promise a game awaits before opening the starting grid.
    let afterRequired
    for (const slot of optional) {
      // A companion can hold the last worker even after it releases the
      // network slot. A cached companion must not immediately take it back.
      const typed = slot.target.plan.groups.some((g) => g.assets.some((a) => a.type && a.type !== 'bytes'))
      if (
        admitting &&
        slot.pending &&
        !slot.pending.loaded &&
        (typed || cache.stats().running >= concurrency)
      )
        cancel(slot)
      if (typed && jobs.length) afterRequired ??= Promise.allSettled(jobs)
      void stage(slot, typed ? afterRequired : undefined)
    }
    if (auto && Number.isFinite(wake)) {
      timer = setTimeout(() => sync().catch(onError), Math.min(2147483647, Math.max(1, wake - now())))
      timer.unref?.()
    }
    return Promise.all(jobs).then(() => undefined)
  }

  // Koota trait listeners can change demand during the host write. Apply
  // those edits in order after ownership crosses the boundary, never while
  // the incoming view still looks like a cancellable preparation.
  let publishing = false
  function afterPublication(work) {
    return (...args) => (publishing ? Promise.resolve().then(() => work(...args)) : work(...args))
  }

  function publishSlot(slot, candidate) {
    const { key, failed } = slot
    const handle = candidate?.view.get(key)?.handle
    publishing = true
    try {
      publish(key, handle?.value)
    } catch (error) {
      slot.failed ??= { candidate }
      reportFailure(onFailure, error, {
        stage: 'runtime',
        code: 'exception',
        feature: key,
        revision: handle?.revision,
        optional: handle?.optional,
      })
      throw error
    } finally {
      publishing = false
    }
    const stale = failed?.candidate
    if (stale && stale !== candidate && stale !== slot.pending && stale !== slot.active) stale.view.dispose()
    slot.failed = undefined
  }

  function commit(boundary) {
    check()
    if (publishing) throw Error('Cannot reenter a publication boundary')
    const time = now()
    if (time >= wake || time < lastClock) sync().catch(onError)
    lastClock = time
    const batch = dirty[boundary]
    if (!batch.size && !unreported[boundary].length) return idle
    // Complete every gate before committing even a private view. A thrown
    // gate leaves the entire boundary dirty and both sets of leases intact.
    const decisions = []
    for (const slot of batch) {
      const { key, pending, active, target } = slot
      const eligible = live(target, time)
      const ready = eligible && pending?.loaded
      const keep = eligible && (active?.id === target.plan.revision || live(active?.target, time))
      try {
        const allow = ready && (!canActivate || canActivate(key, pending.target.plan, time) === true)
        decisions.push({ slot, pending, active, target, keep, ready, allow })
      } catch (error) {
        reportFailure(onFailure, error, {
          stage: 'activate',
          code: 'exception',
          feature: key,
          revision: target.revision,
          optional: target.optional,
        })
        throw error
      }
    }

    const changes = unreported[boundary]
    for (const { slot, pending, active, target, keep, ready, allow } of decisions) {
      // A previous publication can synchronously change another slot's demand.
      if (slot.pending !== pending || slot.active !== active || slot.target !== target) continue
      const { key } = slot
      const previous = keep ? active : undefined
      const next = allow ? pending : previous
      if (allow) {
        // Resolve any ambiguous write before exposing a third value. An
        // expired or withdrawn candidate must never be replayed on retry.
        if (slot.failed && slot.failed.candidate !== pending) publishSlot(slot, previous)
        pending.view.commit()
      }
      if (publish && (next !== active || slot.failed)) publishSlot(slot, next)
      if (!ready || allow) batch.delete(slot)
      if (allow) slot.pending = undefined
      if (next !== active) {
        slot.active = next
        active?.view.dispose()
        changes.push({ key, from: active?.id ?? null, to: next?.id ?? null })
      }
      if (!slot.wanted) watched.delete(key)
    }
    unreported[boundary] = []
    return changes
  }

  function selectTargets(next, keys) {
    const targets = new Map()
    for (const key of keys) {
      if (!next.groups.has(key)) {
        if (!allowMissing && !roots.has(key)) throw Error('Unknown root ' + key)
        continue
      }
      if (next.groups.get(key).alongside) throw Error(key + ': watch its owner instead')
      targets.set(key, resolve(next, key))
    }
    // An installed companion can only be removed at its frame boundary.
    // Reserve room up front for later demand, without fetching cold assets.
    // All non-companion groups (including dependencies) can be watched
    // directly. Count shared hashes once, just like the object cache.
    const reserved = new Set()
    let spare = maxBytes
    for (const group of next.plan.groups) {
      if (group.alongside) continue
      for (const { hash, size } of group.assets) {
        if (!reserved.has(hash)) spare -= size
        reserved.add(hash)
      }
    }
    for (const group of next.plan.groups) {
      if (!group.alongside) continue
      const owner = targets.get(group.alongside)
      if (!owner) continue
      const target = resolve(next, group.id, owner)
      const extra = new Map()
      for (const { hash, size } of group.assets) if (!reserved.has(hash)) extra.set(hash, size)
      const bytes = [...extra.values()].reduce((sum, size) => sum + size, 0)
      if (
        (bytes > 0 && bytes > spare) ||
        (spare < 0 && target.plan.groups.some((g) => g.assets.some((a) => a.size)))
      ) {
        reportFailure(onFailure, undefined, {
          stage: 'plan',
          code: 'budget',
          optional: true,
          feature: group.id,
          revision: target.revision,
        })
        continue
      }
      spare -= bytes
      for (const hash of extra.keys()) reserved.add(hash)
      targets.set(group.id, target)
    }
    for (const [key, target] of targets) {
      const old = watched.get(key)
      if (old && old.boundary !== target.boundary) throw Error(key + ': activation boundary changed')
    }
    return targets
  }

  function configure(next, keys) {
    check()
    let targets
    try {
      targets = selectTargets(next, keys)
    } catch (error) {
      reportFailure(onFailure, error, { stage: 'plan', code: 'invalid', revision: next.plan.revision })
      throw error
    }
    input = next
    roots = keys
    for (const [key, target] of targets) {
      if (!watched.has(key)) watched.set(key, { key, boundary: target.boundary })
    }
    for (const slot of watched.values()) {
      slot.target = targets.get(slot.key)
      slot.wanted = !!slot.target
    }
    return sync()
  }

  return {
    watch: afterPublication((...keys) => configure(input, new Set([...roots, ...keys]))),
    unwatch: afterPublication((...keys) => {
      const keep = new Set(roots)
      for (const key of keys) keep.delete(key)
      return configure(input, keep)
    }),
    update: afterPublication((next) => configure(source(next, onFailure, input.head), roots)),
    get: (key) => watched.get(key)?.active?.view.get(key)?.handle,
    sync: afterPublication(sync),
    // Test and inspection fence for work already admitted, including effects.
    settled: () =>
      Promise.allSettled([...watched.values()].flatMap((s) => (s.pending ? [s.pending.ready] : []))),
    nextHeat: () => commit('nextHeat'),
    nextFrame: () => commit('nextFrame'),
    stats: cache.stats,
    dispose() {
      closed = true
      clearTimeout(timer)
      watched.clear()
      dirty.nextFrame.clear()
      dirty.nextHeat.clear()
      unreported.nextFrame.length = unreported.nextHeat.length = 0
      return pool.dispose()
    },
  }
}
