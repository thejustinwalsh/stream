// Project a single replica snapshot. No clocks, fetching, host callbacks or
// previously active state participate in the result.
import { assetDescriptor, revision } from './plan.mjs'

const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
const capability = (value) => typeof value === 'string' && /^[!-~]{1,128}$/.test(value)
const instant = (value) => Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15

function check(valid) {
  if (!valid) throw new TypeError('Invalid projection row')
}

// Canonicalize the selected JSON value only. Keys may arrive in a different
// order after a merge. Retain array order, including any ordered instructions.
function canonical(value, depth = 0) {
  check(depth <= 128)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    check(Number.isFinite(value))
    return value === 0 ? 0 : value
  }
  check(typeof value === 'object')
  if (Array.isArray(value)) return Array.from(value, (entry) => canonical(entry, depth + 1))
  check(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key], depth + 1)]),
  )
}

function assetsOf(assets) {
  check(Array.isArray(assets))
  const ids = new Set()
  const sizes = new Map()
  return Array.from(assets, (asset) => {
    const file = assetDescriptor(asset)
    const { id, hash, size } = file
    check(!ids.has(id) && (!sizes.has(hash) || sizes.get(hash) === size))
    ids.add(id)
    sizes.set(hash, size)
    return file
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function checkEnvelope(row) {
  const { id, parent, available, requires, variants, start = null, end = null } = row
  check(identifier(id) && (parent === null || identifier(parent)))
  check(row.channel === undefined || identifier(row.channel))
  check(typeof available === 'boolean' && Array.isArray(requires))
  check(Array.from(requires).every(identifier) && new Set(requires).size === requires.length)
  check((start === null || instant(start)) && (end === null || instant(end)))
  check(start === null || end === null || start < end)
  check(Array.isArray(variants) && variants.length > 0)
}

// The producer owns every variant and checks them all. Clients below only
// normalize a single supported variant, leaving future formats opaque.
export function normalizeTreeRow(row) {
  checkEnvelope(row)
  const { id, parent, available, requires, start, end } = row
  const variants = Array.from(row.variants, (variant) => {
    check(capability(variant.capability))
    return { capability: variant.capability, assets: assetsOf(variant.assets), data: canonical(variant.data) }
  })
  check(new Set(variants.map((v) => v.capability)).size === variants.length)
  return {
    id,
    parent,
    available,
    requires: [...requires].sort(),
    ...(row.channel !== undefined && { channel: row.channel }),
    ...(start != null && { start }),
    ...(end != null && { end }),
    variants,
  }
}

function select(row, supported, processors, now) {
  checkEnvelope(row)
  const { id, parent, available, requires, variants, start = null, end = null } = row
  if (!available) return { reason: 'unavailable' }
  if (start !== null && start > now) return { reason: 'scheduled', next: start }
  if (end !== null && end <= now) return { reason: 'expired' }

  let missingProcessor = false
  let assets
  const index = variants.findIndex((variant) => {
    check(capability(variant.capability))
    if (!supported.has(variant.capability)) return false
    assets = assetsOf(variant.assets)
    if (!processors || assets.every((asset) => !asset.type || processors.has(asset.type))) return true
    missingProcessor = true
    return false
  })
  if (index < 0) return { reason: missingProcessor ? 'processor' : 'unsupported' }
  // A malformed supported variant is a delivery error. Never silently fall
  // through to an older implementation after committing to its schema.
  const variant = variants[index]
  const data = canonical(variant.data)
  const feature = { id, parent, requires: [...requires].sort(), capability: variant.capability, assets, data }
  const deps = new Set(feature.requires)
  if (parent !== null) deps.add(parent)
  return { feature, index, deps, next: end }
}

// Kahn's ready queue is a min-heap of authored positions. A newly eligible
// earlier node must precede independent nodes already waiting in the queue.
function pushReady(heap, node) {
  let at = heap.length
  while (at > 0) {
    const parent = (at - 1) >> 1
    if (heap[parent].position < node.position) break
    heap[at] = heap[parent]
    at = parent
  }
  heap[at] = node
}

function popReady(heap) {
  const first = heap[0]
  const last = heap.pop()
  if (!heap.length) return first
  let at = 0
  while (at * 2 + 1 < heap.length) {
    let child = at * 2 + 1
    if (heap[child + 1]?.position < heap[child].position) child++
    if (last.position < heap[child].position) break
    heap[at] = heap[child]
    at = child
  }
  heap[at] = last
  return first
}

// Kosaraju on the unresolved subgraph distinguishes actual cycles from
// dependents. Use explicit stacks so a deep tree cannot exhaust the JS stack.
function markCycles(pending, reasons) {
  const seen = new Set()
  const order = []
  for (const root of pending.values()) {
    if (seen.has(root)) continue
    seen.add(root)
    const stack = [{ node: root, edges: root.deps.values() }]
    while (stack.length) {
      const { node, edges } = stack.at(-1)
      const edge = edges.next()
      if (edge.done) {
        stack.pop()
        order.push(node)
        continue
      }
      const dep = pending.get(edge.value)
      if (dep && !seen.has(dep)) {
        seen.add(dep)
        stack.push({ node: dep, edges: dep.deps.values() })
      }
    }
  }
  for (const root of order.reverse()) {
    if (!seen.delete(root)) continue
    const group = [root]
    for (const node of group) {
      for (const user of node.users) if (seen.delete(user)) group.push(user)
    }
    if (group.length > 1 || root.deps.has(root.feature.id)) {
      for (const node of group) reasons.set(node.feature.id, 'cycle')
    }
  }
}

export function projectTree(rows, { capabilities, processors, now }) {
  if (!Array.isArray(rows) || !instant(now)) throw new TypeError('Expected rows and UTC epoch milliseconds')
  if (!Array.isArray(capabilities) && !(capabilities instanceof Set))
    throw new TypeError('Expected capabilities')
  const supported = new Set(capabilities)
  if (![...supported].every(capability)) throw new TypeError('Invalid capability')
  if (processors !== undefined && !Array.isArray(processors) && !(processors instanceof Set))
    throw TypeError('Expected asset processors')
  const available = processors === undefined ? undefined : new Set(processors)
  if (available && ![...available].every(identifier)) throw TypeError('Invalid asset processor')

  const definitions = new Map()
  const reasons = new Map()
  for (const row of rows) {
    const id = typeof row?.id === 'string' ? row.id : ''
    if (definitions.has(id)) reasons.set(id, 'duplicate')
    else definitions.set(id, row)
  }
  const pending = new Map()
  let nextChange = null
  for (const [id, row] of definitions) {
    if (reasons.has(id)) continue
    let selected
    try {
      selected = select(row, supported, available, now)
    } catch {
      reasons.set(id, 'invalid')
      continue
    }
    const { next, reason, deps } = selected
    if (next != null && (nextChange === null || next < nextChange)) nextChange = next
    if (reason) reasons.set(id, reason)
    else if ([...deps].some((dep) => !definitions.has(dep))) reasons.set(id, 'missing')
    else pending.set(id, { ...selected, position: pending.size, users: [], remaining: deps.size })
  }

  const ready = []
  for (const node of pending.values()) {
    for (const dep of node.deps) pending.get(dep)?.users.push(node)
    if (!node.remaining) pushReady(ready, node)
  }
  const active = []
  const revisions = new Map()
  while (ready.length) {
    const { feature, index, deps, users } = popReady(ready)
    const hash = revision([feature, Array.from(deps, (dep) => revisions.get(dep))])
    active.push({ ...feature, index, revision: hash })
    revisions.set(feature.id, hash)
    pending.delete(feature.id)
    for (const user of users) if (--user.remaining === 0) pushReady(ready, user)
  }

  markCycles(pending, reasons)
  const blocked = []
  for (const id of definitions.keys()) {
    if (!revisions.has(id)) blocked.push({ id, reason: reasons.get(id) ?? 'dependency' })
  }
  return { active, blocked, revision: revision([...revisions.values()]), nextChange }
}
