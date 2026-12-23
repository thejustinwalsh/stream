import { VersionVector } from '#stream-loro'
import { digest, revision } from './plan.mjs'
import { sha } from './release.mjs'
import { createTree } from './tree.mjs'

const hash = (value) => typeof value === 'string' && sha.test(value)
function descriptor(ref) {
  if (!hash(ref?.hash) || !Number.isSafeInteger(ref.size) || ref.size < 1)
    throw Error('Invalid Stream object descriptor')
  return Object.freeze({ hash: ref.hash, size: ref.size })
}

// Retain an immutable copy, including while waiting in an update queue.
function parse(input) {
  if (
    input?.schema !== 1 ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 1 ||
    !hash(input.state)
  )
    throw Error('Invalid Stream tree head')
  const head = {
    schema: 1,
    sequence: input.sequence,
    state: input.state,
    snapshot: descriptor(input.snapshot),
  }
  if (input.bootstrap !== undefined) head.bootstrap = descriptor(input.bootstrap)
  if (input.patch !== undefined) {
    if (input.sequence === 1 || !hash(input.patch?.from)) throw Error('Invalid Stream patch base')
    head.patch = Object.freeze({ from: input.patch.from, ...descriptor(input.patch) })
  }
  return Object.freeze(head)
}

// Equivalent replicas need not serialize to identical snapshots. Bind the
// release to both the applied history and the visible, ordered definitions.
function inspect(tree, prior) {
  const version = VersionVector.decode(tree.version())
  const base = prior && VersionVector.decode(prior)
  try {
    if (base && version.compare(base) !== 1) throw Error('Stream history does not advance the live tree')
    const rows = tree.rows()
    return { rows, state: revision([[...version.toJSON()].sort(), rows]) }
  } finally {
    base?.free()
    version.free()
  }
}

function state(tree, prior) {
  return inspect(tree, prior).state
}

function apply(tree, bytes, kind) {
  if (tree.receive(bytes, kind).pending) throw Error('Stream release has missing predecessors')
}

// Only head.json is mutable. Publish it last, after every referenced object.
export function encodeRelease(build, previousHead, { bootstrap = false } = {}) {
  const previous = previousHead && parse(previousHead)
  const files = new Map()
  const write = (bytes) => {
    const hash = digest(bytes)
    files.set('objects/' + hash, bytes)
    return { hash, size: bytes.byteLength }
  }
  const next = createTree()
  const base = createTree()
  try {
    apply(next, build.snapshot, 'snapshot')
    if (previous) {
      apply(base, build.base, 'snapshot')
      if (state(base) !== previous.state) throw Error('Build is based on a different release')
      if (!build.changed) {
        if (state(next) !== previous.state) throw Error('Unexpected Stream revision')
        return { head: previous, files }
      }
    }
    const head = {
      schema: 1,
      sequence: (previous?.sequence ?? 0) + 1,
      state: state(next, previous && base.version()),
      snapshot: write(build.snapshot),
    }
    if (bootstrap && next.rows().length) {
      const compact = next.bootstrap()
      const reader = createTree({ subscriber: true })
      try {
        apply(reader, compact, 'shallow-snapshot')
        if (state(reader) !== head.state) throw Error('Bootstrap state mismatch')
        head.bootstrap = write(compact)
      } finally {
        reader.dispose()
      }
    }
    if (previous) {
      apply(base, build.delta, 'update')
      if (state(base) !== head.state) throw Error('Patch does not reconstruct the published state')
      head.patch = { from: previous.snapshot.hash, ...write(build.delta) }
    }
    for (const [hash, bytes] of previous ? build.added : build.objects) {
      if (write(bytes).hash !== hash) throw Error('Invalid Stream asset hash')
    }
    return { head: parse(head), files }
  } finally {
    next.dispose()
    base.dispose()
  }
}

// A publisher can precompute a second head for a widely installed baseline.
// The reader verifies the same target state across any number of releases.
export function encodeCatchUp(baseSnapshot, targetSnapshot, targetHead) {
  const head = parse(targetHead)
  const from = digest(baseSnapshot)
  if (
    head.sequence < 2 ||
    targetSnapshot.length !== head.snapshot.size ||
    digest(targetSnapshot) !== head.snapshot.hash
  )
    throw Error('Invalid catch-up target')
  const base = createTree()
  const target = createTree()
  try {
    apply(base, baseSnapshot, 'snapshot')
    apply(target, targetSnapshot, 'snapshot')
    const version = base.version()
    if (state(target, version) !== head.state) throw Error('Unexpected catch-up state')
    const bytes = target.delta(version)
    apply(base, bytes, 'update')
    if (state(base) !== head.state) throw Error('Catch-up state mismatch')
    const hash = digest(bytes)
    return {
      head: parse({ ...head, patch: { from, hash, size: bytes.length } }),
      files: new Map([['objects/' + hash, bytes]]),
    }
  } finally {
    base.dispose()
    target.dispose()
  }
}

export function openTreeFeed({ read, preferBootstrap = true, acceptHead }) {
  const lifetime = new AbortController()
  let current = createTree()
  let verifiedRows
  let head
  let tail = Promise.resolve()

  async function install(next, signal) {
    signal.throwIfAborted()
    if (head && next.sequence <= head.sequence) {
      if (
        next.sequence === head.sequence &&
        next.state === head.state &&
        next.snapshot.hash === head.snapshot.hash &&
        next.snapshot.size === head.snapshot.size
      ) {
        if (acceptHead) await acceptHead(next, signal)
        signal.throwIfAborted()
        return false
      }
      throw Error('Stale or conflicting Stream sequence')
    }
    const patch = head && next.patch?.from === head.snapshot.hash && next.patch
    // A catch-up head can target a different baseline, even at N+1. Rebuild
    // from its checkpoint and enforce the same causal-history test below.
    const bootstrap = !patch && preferBootstrap && next.bootstrap
    const ref = patch || bootstrap || next.snapshot
    const bytes = await read(ref.hash, { signal, size: ref.size })
    signal.throwIfAborted()
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== ref.size || digest(bytes) !== ref.hash)
      throw Error('Stream release integrity check failed')

    const staged = createTree({ subscriber: true })
    let candidate
    try {
      if (patch) apply(staged, current.snapshot())
      apply(staged, bytes, patch ? 'update' : bootstrap ? 'shallow-snapshot' : 'snapshot')
      candidate = inspect(staged, head && current.version())
      if (candidate.state !== next.state) throw Error('Stream release state mismatch')
      if (acceptHead) await acceptHead(next, signal)
      signal.throwIfAborted()
    } catch (error) {
      staged.dispose()
      throw error
    }
    current.dispose()
    current = staged
    verifiedRows = candidate.rows
    head = next
    return true
  }

  return {
    // Keep a stable read-only view for long-lived connections.
    tree: Object.freeze({
      // Keep only the rows verified for the installed head. Readers can edit
      // their copies without another Wasm traversal or definition parse.
      rows: () => (verifiedRows ? structuredClone(verifiedRows) : current.rows()),
      version: () => current.version(),
      snapshot: () => current.snapshot(),
    }),
    get head() {
      return head
    },
    async update(input, signal) {
      const next = parse(input)
      const abort = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
      const job = tail.then(() => install(next, abort))
      tail = job.catch(() => {})
      return job
    },
    dispose() {
      lifetime.abort()
      verifiedRows = undefined
      current.dispose()
    },
  }
}
