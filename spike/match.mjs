import { openTreeFeed } from './distribution.mjs'
import { connectTree } from './connection.mjs'
import { digest, revision } from './plan.mjs'
import { projectTree } from './projection.mjs'
import { composeOutputs } from './steps.mjs'
import { retryDelivery } from '../dist/retry.js'

const sessionFeed = Symbol('Room feed')
const delivery = Symbol('Pending offer read policy')

// Offers come from the authenticated room. A receipt checks compatibility
// between honest participants. It does not prove execution by a remote peer.
function token(id) {
  if (typeof id !== 'string' || !/^[!-~]{1,128}$/.test(id)) throw TypeError('Invalid match identifier')
  return id
}
function setOf(items) {
  if (!Array.isArray(items) || items.length > 4096) throw TypeError('Invalid match list')
  return new Set(items.map(token))
}

function source(local, limit) {
  const { cache, read } = local
  return async (hash, { signal, size }) => {
    signal.throwIfAborted()
    if (size > limit) throw Error('Match object exceeds budget')
    const existing = cache?.get(hash)
    if (existing instanceof Uint8Array && existing.length === size && digest(existing) === hash)
      return new Uint8Array(existing)
    cache?.delete(hash)
    const policy = local[delivery]
    const bytes = policy
      ? await retryDelivery((cancel) => read(hash, { signal: cancel, size }), { ...policy, signal })
      : await read(hash, { signal, size })
    signal.throwIfAborted()
    if (!(bytes instanceof Uint8Array) || bytes.length !== size) throw Error('Invalid match object')
    const owned = new Uint8Array(bytes)
    if (digest(owned) !== hash) throw Error('Invalid match object')
    if (cache) {
      let used = owned.length
      for (const held of cache.values()) used += held.byteLength
      for (const [key, held] of cache) {
        if (used <= limit) break
        cache.delete(key)
        used -= held.byteLength
      }
      cache.set(hash, new Uint8Array(owned))
    }
    return owned
  }
}

// The feed can advance independently. The materialized values used in a
// simulation are immutable and cannot change after the starting signal.
async function materialize(offer, local) {
  const { contract, round, at } = offer
  token(round)
  if (token(contract) !== local.contract || !Number.isSafeInteger(at))
    throw Error('Incompatible match contract')
  const roots = [...setOf(offer.roots ?? [])]
  if (!roots.length && !offer.channel) throw Error('No required match roots')
  const capabilities = setOf(offer.capabilities)
  const processors = offer.processors === undefined ? local.processors : setOf(offer.processors)
  const operations = Object.fromEntries(
    Object.entries(local.operations).filter(([id]) => capabilities.has(id)),
  )
  const maxBytes = local.maxBytes ?? 32 * 1024 * 1024
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw Error('Invalid match budget')
  const read = source(local, maxBytes)
  const feed = local[sessionFeed] ?? openTreeFeed({ read })
  let live
  async function dispose() {
    if (!local[sessionFeed]) feed.dispose()
    await live?.dispose()
  }
  try {
    await feed.update(offer.head, local.signal)
    if (offer.optional || offer.channel) {
      const rows = feed.tree.rows()
      const eligible = new Set(
        projectTree(rows, { capabilities, processors, now: at }).active.map((n) => n.id),
      )
      // Select only from the current publisher's explicit alternatives.
      // History and the client's cached editions never grant permission.
      if (offer.channel) {
        const channel = token(offer.channel)
        const world = rows.find((row) => row.channel === channel && eligible.has(row.id))
        if (!world) throw Error('No compatible world in this release')
        if (!roots.includes(world.id)) roots.push(world.id)
      }
      for (const id of setOf(offer.optional ?? []))
        if (eligible.has(id) && !roots.includes(id)) roots.push(id)
    }
    live = await connectTree(feed.tree, {
      operations,
      processors,
      assetPool: local.assetPool,
      stepBuffer: local.stepBuffer,
      stepBuffers: local.stepBuffers,
      now: () => at,
      maxBytes,
      read: (hash, options) =>
        read(
          hash,
          local.signal ? { ...options, signal: AbortSignal.any([local.signal, options.signal]) } : options,
        ),
    })
    local.signal?.throwIfAborted()
    const cancel = live.discard
    local.signal?.addEventListener('abort', cancel, { once: true })
    let prepared
    try {
      prepared = await live.prepare(roots)
    } finally {
      local.signal?.removeEventListener('abort', cancel)
    }
    local.signal?.throwIfAborted()
    if (!prepared || !live.commit() || roots.some((id) => live.get(id) === undefined))
      throw Error('Required match content unavailable')
    local.signal?.throwIfAborted()
    let until = Infinity
    const required = new Set()
    const variants = new Map(live.plan().active.map(({ id, index }) => [id, index]))
    for (const row of feed.tree.rows()) {
      if (!variants.has(row.id)) continue
      if (row.end != null) until = Math.min(until, row.end)
      for (const { type } of row.variants[variants.get(row.id)].assets)
        if (type && type !== 'bytes') required.add(type)
    }
    const values = live.active().map((id) => [id, live.get(id)])
    const digest = revision([contract, round, at, feed.head.state, roots, live.plan().revision, values])
    const selected = Object.freeze([...new Set(live.plan().active.map((n) => n.capability))].sort())
    const pin = Object.freeze({
      contract,
      round,
      at,
      roots: Object.freeze(roots),
      capabilities: selected,
      ...(processors !== undefined || required.size
        ? { processors: Object.freeze([...required].sort()) }
        : {}),
      head: feed.head,
      digest,
    })
    return { offer: pin, until, digest, get: live.get, step: live.step, stepBatch: live.stepBatch, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function joinMatch(offer, local) {
  for (const id of setOf(offer.capabilities)) {
    if (!Object.hasOwn(local.operations, id)) throw Error('Missing match capability ' + id)
  }
  if (local.processors !== undefined) {
    const installed = setOf(local.processors)
    for (const type of setOf(offer.processors ?? []))
      if (!installed.has(type)) throw Error('Missing match processor ' + type)
  }
  const result = await materialize(offer, local)
  if (result.digest !== offer.digest) {
    await result.dispose()
    throw Error('Incompatible match digest')
  }
  const { get, dispose, digest } = result
  return {
    get,
    step: result.step,
    stepBatch: result.stepBatch,
    dispose,
    digest,
    receipt: Object.freeze({ round: result.offer.round, digest }),
  }
}

export async function hostMatch(options) {
  const players = new Set()
  let capabilities = Object.keys(options.operations)
  let processors = options.processors === undefined ? undefined : setOf(options.processors)
  for (const { id, capabilities: available, processors: types } of options.players) {
    if (players.has(token(id))) throw Error('Duplicate match participant')
    players.add(id)
    const installed = setOf(available)
    capabilities = capabilities.filter((name) => installed.has(name))
    if (types !== undefined) {
      const installed = setOf(types)
      processors = processors ? new Set([...processors].filter((type) => installed.has(type))) : installed
    }
  }
  if (!players.size) throw Error('Empty match')
  const match = await materialize(
    { ...options, capabilities, processors: processors && [...processors] },
    options,
  )
  let closed = false,
    started = false
  const ready = new Set()
  return {
    offer: match.offer,
    get: match.get,
    step: match.step,
    stepBatch: match.stepBatch,
    digest: match.digest,
    ack(id, receipt) {
      if (closed || started || !players.has(id)) return false
      if (receipt?.round !== match.offer.round || receipt.digest !== match.digest) {
        ready.delete(id)
        return false
      }
      ready.add(id)
      return true
    },
    leave(id) {
      if (!started && players.has(id)) ready.delete(id)
    },
    start(now) {
      if (
        closed ||
        started ||
        ready.size !== players.size ||
        !Number.isSafeInteger(now) ||
        now < match.offer.at ||
        now >= match.until ||
        options.signal?.aborted
      )
        return false
      started = true
      return true
    },
    dispose() {
      closed = true
      return match.dispose()
    },
  }
}

// A persistent replica follows releases, while separate value maps let the
// room finish today's race and prepare the next one concurrently.
function session(options) {
  const idle = composeOutputs([], options.stepBuffer, options.stepBuffers)
  const cache = options.cache ?? new Map()
  const local = { ...options, cache }
  const feed = openTreeFeed({ read: source(local, local.maxBytes ?? 32 * 1024 * 1024) })
  local[sessionFeed] = feed
  let active,
    pending,
    closed = false,
    last = 0,
    inflight,
    attempt
  function discard() {
    const previous = pending
    pending = undefined
    return previous?.dispose()
  }
  async function stage(prepare, policy) {
    if (closed || (inflight && !policy)) throw Error('Room closed or already staging')
    const controller = new AbortController()
    const signals = [controller.signal, local.signal, policy?.signal].filter(Boolean)
    if (policy) {
      const remaining = policy.deadline - Date.now()
      if (!Number.isSafeInteger(policy.deadline) || remaining > 0x7fffffff)
        throw RangeError('Invalid delivery deadline')
      if (remaining <= 0) throw new DOMException('Delivery deadline elapsed', 'TimeoutError')
      signals.push(AbortSignal.timeout(remaining))
    }
    const signal = AbortSignal.any(signals)
    signal.throwIfAborted()
    // A shared replica has one writer. Cancel and drain the previous read
    // before staging a replacement, retaining only verified object bytes.
    const previous = inflight
    attempt?.abort()
    attempt = controller
    const old = discard()
    const task = Promise.all([previous?.catch(() => {}), old]).then(async () => {
      signal.throwIfAborted()
      local[delivery] = policy
      const value = await prepare({ ...local, signal })
        .finally(() => {
          // The object reader and room clock share one absolute deadline.
          if (policy && Date.now() >= policy.deadline)
            controller.abort(new DOMException('Delivery deadline elapsed', 'TimeoutError'))
        })
        .catch((error) => {
          signal.throwIfAborted()
          throw error
        })
      if (signal.aborted || closed) {
        await value.dispose()
        signal.throwIfAborted()
        throw Error('Room closed')
      }
      pending = value
      return value
    })
    inflight = task
    try {
      return await task
    } finally {
      if (task === inflight) {
        attempt = undefined
        inflight = undefined
        local[delivery] = undefined
      }
    }
  }
  function check(n) {
    if (closed || local.signal?.aborted || !Number.isSafeInteger(n) || n !== last + 1)
      throw Error('Room clock discontinuity')
  }
  function advance(n, swap) {
    if (swap) {
      const prior = active
      active = pending
      pending = undefined
      void prior?.dispose()
    }
    last = n
  }
  return {
    local,
    stage,
    check,
    advance,
    discard,
    finish() {
      const prior = active
      active = undefined
      void prior?.dispose()
    },
    get active() {
      return active
    },
    get pending() {
      return pending
    },
    get busy() {
      return !!inflight || closed
    },
    state: {
      get digest() {
        return active?.digest
      },
      get: (id) => active?.get(id),
      step: (value, tick, output) => (active ?? idle).step(value, tick, output),
      stepBatch: (tick, count, output) => (active ?? idle).stepBatch(tick, count, output),
      async dispose() {
        closed = true
        attempt?.abort()
        feed.dispose()
        await Promise.allSettled([inflight, discard(), active?.dispose()])
        active = undefined
      },
    },
  }
}

export function createLivePeer(options) {
  const s = session(options)
  return Object.assign(s.state, {
    finish: s.finish,
    async stage(offer) {
      const next = await s.stage((local) => joinMatch(offer, local))
      return next.receipt
    },
    async ready(offer, options = {}) {
      const pinned = structuredClone(offer)
      const policy = { ...options, deadline: options.deadline ?? Date.now() + 15_000 }
      const next = await s.stage((local) => joinMatch(pinned, local), policy)
      return next.receipt
    },
    tick(frame) {
      s.check(frame.tick)
      const matches = (match) =>
        !!match && frame.digest === match.digest && frame.round === match.receipt.round
      if (frame.start ? !matches(s.pending) : !matches(s.active)) throw Error('Room state required')
      s.advance(frame.tick, frame.start)
    },
  })
}

function roster(players) {
  const ids = new Set()
  return players.map(({ id, capabilities, processors }) => {
    if (ids.has(token(id))) throw Error('Duplicate match participant')
    ids.add(id)
    return {
      id,
      capabilities: [...setOf(capabilities)],
      processors: processors === undefined ? undefined : [...setOf(processors)],
    }
  })
}
export function createLiveRoom(options) {
  const s = session(options)
  let players = roster(options.players),
    racing = false,
    upgrade,
    serial = 0
  function settle() {
    if (racing || players.length || !upgrade || s.busy) return
    s.local.operations = upgrade.operations
    s.local.contract = upgrade.contract
    upgrade = undefined
  }
  return Object.assign(s.state, {
    async propose({ head, round = String(++serial), at, roots, optional } = {}) {
      const next = await s.stage(async (local) => {
        const latest = options.latest ? await options.latest() : head
        return hostMatch({
          ...local,
          head: latest,
          round,
          at: at ?? (options.now ?? Date.now)(),
          roots,
          optional,
          players,
        })
      })
      return next.offer
    },
    ack(id, receipt) {
      return s.pending?.ack(id, receipt) ?? false
    },
    // Roster changes affect admission to the NEXT race exclusively.
    setPlayers(next) {
      if (s.busy) throw Error('Room closed or already staging')
      players = roster(next)
      void s.discard()
      settle()
    },
    // This is trusted, locally installed server code. A document or packet
    // never supplies a function or a URL to execute.
    upgradeWhenIdle({ contract, operations }) {
      upgrade = { contract: token(contract), operations: { ...operations } }
      settle()
    },
    tick(n, now) {
      s.check(n)
      const start = !racing
      if (start && !s.pending?.start(now)) return
      s.advance(n, start)
      racing = true
      return { tick: n, start, round: s.active.offer.round, digest: s.active.digest }
    },
    finish() {
      if (!racing) throw Error('No active race')
      racing = false
      s.finish()
      settle()
    },
  })
}
