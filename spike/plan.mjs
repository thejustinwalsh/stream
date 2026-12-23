// Consumer side of the spike. Rebuild the checked projection from data alone.
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

const encoder = new TextEncoder()
export const digest = (bytes) => bytesToHex(sha256(typeof bytes === 'string' ? encoder.encode(bytes) : bytes))
export const revision = (value) => digest(JSON.stringify(value))
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const byId = (a, b) => compare(a.id, b.id)

function name(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value))
    throw Error('Invalid identifier')
  return value
}
function integer(n, max) {
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw Error('Expected integer in 0..' + max)
  return n
}

// Static plans and selected tree variants share one wire format. Raw bytes
// retain the original descriptor, so untyped revisions remain stable.
export function assetDescriptor({ id, hash, size, type }) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid asset hash')
  if (type === 'module') throw Error('Invalid asset type')
  const descriptor = { id: name(id), hash, size: integer(size, Number.MAX_SAFE_INTEGER) }
  if (type !== undefined && type !== 'bytes') descriptor.type = name(type)
  return descriptor
}

// Compare plain data field by field. Object key order is irrelevant while
// array order and unexpected fields are significant for a compiled plan.
export function sameData(value, expected) {
  if (Object.is(value, expected)) return true
  if (!value || !expected || typeof value !== 'object' || typeof expected !== 'object') return false
  if (Object.getPrototypeOf(value) !== Object.getPrototypeOf(expected)) return false
  const keys = Object.keys(expected)
  if (keys.length !== Object.keys(value).length) return false
  if (Array.isArray(value) && value.length !== expected.length) return false
  return keys.every((k) => Object.hasOwn(value, k) && sameData(value[k], expected[k]))
}

function operation(id, activate, op) {
  let canonical
  switch (op.kind) {
    case 'impulse':
      canonical = { kind: 'impulse', amount: integer(op.amount, 1600) }
      break
    case 'surface':
      canonical = { kind: 'surface', keepPercent: integer(op.keepPercent, 100) }
      break
    case 'attach':
      canonical = { kind: 'attach', to: name(op.to), trait: name(op.trait) }
      break
    default:
      throw Error(id + ': unsupported system ' + op.kind)
  }
  if (!sameData(op, canonical)) throw Error(id + ': invalid system options')
  const boundary = op.kind === 'attach' ? 'nextFrame' : 'nextHeat'
  if (activate !== boundary) throw Error(id + ': ' + op.kind + ' requires ' + boundary)
  return canonical
}

// Normalize only the inputs whose composition the host defines. A stable
// sort cannot turn arbitrary conflicting writes into a valid schedule.
export function normalize({ id, activate, start, end, alongside, requires, assets, systems }) {
  name(id)
  if (!['nextHeat', 'nextFrame'].includes(activate)) throw Error(id + ': unsupported boundary')
  // UTC epoch milliseconds, inclusive start and exclusive end. The loader
  // intersects these windows across the dependency closure at admission.
  for (const value of [start, end]) {
    if (value !== null && (!Number.isSafeInteger(value) || Math.abs(value) > 8.64e15))
      throw Error(id + ': invalid window, expected UTC epoch milliseconds')
  }
  if (start !== null && end !== null && start >= end) throw Error(id + ': start must precede end')
  const refs = requires.map(name).sort()
  const files = assets.map(assetDescriptor).sort(byId)
  if (new Set(files.map((a) => a.id)).size !== files.length) throw Error(id + ': duplicate asset')
  if (new Set(refs).size !== refs.length) throw Error(id + ': duplicate dependency')
  const ops = systems
    .map((op) => operation(id, activate, op))
    .sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)))
  const row = { id, activate, start, end, requires: refs, assets: files, systems: ops }
  if (alongside !== undefined) {
    if (activate !== 'nextFrame') throw Error(id + ': alongside requires nextFrame')
    row.alongside = name(alongside)
  }
  return row
}

// One host writer for speed. Sum impulses, cap once, then apply the
// strongest surface loss and round once. Neither arrival nor IDs set physics.
function speedRule(groups) {
  let impulse = 0
  let keepPercent = 100
  const owners = new Map()
  for (const { id, systems } of groups) {
    for (const op of systems) {
      if (op.kind === 'impulse') impulse += op.amount
      if (op.kind === 'surface') keepPercent = Math.min(keepPercent, op.keepPercent)
      if (op.kind === 'attach') {
        const key = op.to + '/' + op.trait
        if (owners.has(key)) throw Error('Conflicting owners of ' + key + ': ' + owners.get(key) + ', ' + id)
        owners.set(key, id)
      }
    }
  }
  return { rule: 'speed-v1', impulse, keepPercent }
}

export function tick(speed, plan) {
  const { impulse, keepPercent } = plan.speed
  return Math.floor((Math.min(1600, integer(speed, 1600) + impulse) * keepPercent) / 100)
}

// First select the closure. Then schedule over the entire selected set, so
// redundant roots cannot affect the order (or invalidate a restored plan).
function closure(graph, roots) {
  const selected = new Set(roots === undefined ? graph.keys() : roots.map(name))
  // A release includes each selected heat root's optional frame groups.
  // They get their own dependencies and never enter the owner's digest.
  for (const { id, alongside } of graph.values()) {
    if (!alongside) continue
    if (graph.get(alongside)?.activate !== 'nextHeat')
      throw Error(id + ': missing or invalid nextHeat companion owner ' + alongside)
    if (selected.has(alongside)) selected.add(id)
    else if (selected.has(id)) throw Error(id + ': select via companion owner ' + alongside)
  }
  for (const id of selected) {
    const node = graph.get(id)
    if (!node) throw Error('Missing dependency: ' + id)
    for (const dep of node.requires) {
      if (!graph.has(dep)) throw Error('Missing dependency: ' + id + ' -> ' + dep)
      selected.add(dep)
    }
  }
  return [...selected].sort()
}

export function project(rows, { roots } = {}) {
  const graph = new Map()
  for (const raw of rows) {
    const row = normalize(raw)
    if (graph.has(row.id)) throw Error('Conflicting definitions of ' + row.id)
    graph.set(row.id, row)
  }
  const ordered = new Map()
  const stack = new Set()
  const windows = new Map()
  function visit(id) {
    if (ordered.has(id)) return ordered.get(id)
    if (stack.has(id)) throw Error('Dependency cycle: ' + [...stack, id].join(' -> '))
    const row = graph.get(id)
    if (!row) throw Error('Missing dependency: ' + [...stack, id].join(' -> '))
    stack.add(id)
    const dependencies = row.requires.map(visit)
    stack.delete(id)
    const companion = dependencies.find((dep) => dep.alongside)
    if (companion) throw Error(id + ': cannot require optional companion ' + companion.id)
    if (dependencies.some((dep) => dep.activate !== row.activate))
      throw Error(id + ': mixed activation boundaries')
    let start = row.start ?? -Infinity
    let end = row.end ?? Infinity
    for (const dep of row.requires) {
      start = Math.max(start, windows.get(dep).start)
      end = Math.min(end, windows.get(dep).end)
    }
    if (start >= end) throw Error(id + ': no common activation window across dependencies')
    windows.set(id, { start, end })
    const hash = revision({ row, dependencies: dependencies.map((d) => d.revision) })
    const group = { ...row, revision: hash }
    ordered.set(id, group)
    return group
  }
  for (const id of closure(graph, roots)) visit(id)
  const groups = [...ordered.values()]
  for (const { id, alongside } of groups) {
    if (!alongside) continue
    const owner = windows.get(alongside)
    const own = windows.get(id)
    if (Math.max(owner.start, own.start) >= Math.min(owner.end, own.end))
      throw Error(id + ': no common activation window with ' + alongside)
  }
  const speed = speedRule(groups)
  const simDigest = revision({ speed, groups: groups.filter((g) => g.activate === 'nextHeat') })
  const plan = { schema: 1, groups, speed, simDigest }
  return { ...plan, revision: revision(plan) }
}

// Resolve a verified plan for one activation unit. Detach optional links
// before traversing, so frame work cannot hold a heat open (or vice versa).
export function select(plan, roots) {
  return project(
    plan.groups.map(({ alongside, ...group }) => group),
    { roots },
  )
}

// Detect corrupted or malformed plans. Origin approval is a separate concern.
export function verifyPlan(plan) {
  try {
    return sameData(plan, project(plan.groups))
  } catch {
    return false
  }
}
