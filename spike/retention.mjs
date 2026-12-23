import { sha } from './release.mjs'

const hash = (value) => typeof value === 'string' && sha.test(value)
const time = (value) => Number.isSafeInteger(value) && value >= 0

function descriptor(ref, sizes) {
  if (!hash(ref?.hash) || !Number.isSafeInteger(ref.size) || ref.size < 1)
    throw Error('Invalid retention descriptor')
  if (sizes.has(ref.hash) && sizes.get(ref.hash) !== ref.size)
    throw Error('Inconsistent retention descriptor size')
  sizes.set(ref.hash, ref.size)
  return ref.hash
}

// Pure mark-and-sweep over a publisher's complete release ledger. The state
// digest identifies a logical projection, not an independently stored file.
// The caller supplies ALL asset hashes, including unchanged and cold variants.
export function planRetention(history, { now, graceMs, inUse = [] }) {
  if (!Array.isArray(history) || !history.length) throw Error('Expected complete release history')
  if (!time(now) || !time(graceMs)) throw Error('Invalid retention clock or grace period')
  if (!Array.isArray(inUse) && !(inUse instanceof Set)) throw Error('Expected release sequence pins')
  const pinned = new Set(inUse)
  for (const pin of pinned) {
    if (!Number.isSafeInteger(pin) || pin < 1 || pin > history.length) throw Error('Unknown release pin')
  }

  const keep = new Set()
  const candidates = new Set()
  const snapshots = new Set()
  const sizes = new Map()
  let previousTime = 0
  for (let i = 0; i < history.length; i++) {
    const { head, objects, publishedAt } = history[i] ?? {}
    if (head?.schema !== 1 || head.sequence !== i + 1 || !hash(head.state))
      throw Error('Invalid or incomplete release history')
    if (!time(publishedAt) || publishedAt < previousTime || publishedAt > now)
      throw Error('Invalid release publication time')
    previousTime = publishedAt
    if (!Array.isArray(objects)) throw Error('Expected complete release asset list')

    // Grace starts when the successor became visible, regardless of how long
    // this release spent as the current head. Avoid overflow in time + grace.
    const live =
      i === history.length - 1 || pinned.has(head.sequence) || now - history[i + 1]?.publishedAt < graceMs
    const mark = live ? keep : candidates
    const snapshot = descriptor(head.snapshot, sizes)
    mark.add(snapshot)
    if (head.bootstrap !== undefined) mark.add(descriptor(head.bootstrap, sizes))
    if (head.patch !== undefined) {
      if (!snapshots.has(head.patch?.from)) throw Error('Unknown patch base in release history')
      mark.add(head.patch.from)
      mark.add(descriptor(head.patch, sizes))
    }
    snapshots.add(snapshot)
    for (const digest of objects) {
      if (!hash(digest)) throw Error('Invalid release asset digest')
      mark.add(digest)
    }
  }
  // An object may appear in multiple releases and in multiple roles. A single
  // live reference wins, including a patch to an otherwise retired snapshot.
  for (const digest of keep) candidates.delete(digest)
  return { keep: [...keep].sort(), retire: [...candidates].sort() }
}
