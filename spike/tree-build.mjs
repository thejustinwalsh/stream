// Trusted, single-writer CI. Each input describes the complete desired tree.
// Existing IDs keep their native Loro identity across moves and record edits.
import { digest } from './plan.mjs'
import { normalizeTreeRow } from './projection.mjs'
import { createTree } from './tree.mjs'
import { checkOutputOrders, compileStep, integerSteps } from './steps.mjs'
import { checkCompatibility } from './compatibility.mjs'

function fields(input, names) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) throw Error('Expected a plain record')
  for (const key of Object.keys(input)) if (!names.includes(key)) throw Error('Unknown field ' + key)
}

function compile(spec, objects) {
  fields(spec, ['id', 'parent', 'available', 'requires', 'start', 'end', 'variants', 'channel'])
  const { id, parent = null, available = true, requires = [], start, end } = spec
  if (!Array.isArray(spec.variants)) throw Error('Expected variants for ' + id)
  const variants = Array.from(spec.variants, (variant) => {
    fields(variant, ['capability', 'assets', 'data'])
    const { capability, assets = [], data } = variant
    if (!Array.isArray(assets)) throw Error('Expected assets for ' + id)
    const files = Array.from(assets, (file) => {
      fields(file, ['id', 'bytes', 'type'])
      if (!(file.bytes instanceof Uint8Array)) throw Error('Expected Uint8Array for ' + id)
      const bytes = new Uint8Array(file.bytes)
      const hash = digest(bytes)
      if (!objects.has(hash)) objects.set(hash, bytes)
      return { id: file.id, hash, size: bytes.byteLength, type: file.type }
    })
    if (Object.hasOwn(integerSteps, capability)) {
      const code = files.find((file) => file.id === 'code')
      const value = integerSteps[capability]({ data })
      compileStep(objects.get(code?.hash), capability === 'step.i32.v1' ? value : value.parameter)
    }
    return { capability, assets: files, data }
  })
  return normalizeTreeRow({ id, parent, available, requires, start, end, variants, channel: spec.channel })
}

function indexRows(rows) {
  const index = new Map()
  const ancestors = []
  for (const row of rows) {
    const { id, parent } = row
    if (index.has(id)) throw Error('Duplicate feature ' + id)
    while (ancestors.length && ancestors.at(-1) !== parent) ancestors.pop()
    if (parent !== null && !ancestors.length) throw Error('Invalid preorder or missing parent for ' + id)
    ancestors.push(id)
    index.set(id, row)
  }
  return index
}

// Missing prerequisites are legal releases. A cycle among known features
// cannot be fixed by a later availability switch, so reject it before writing.
export function checkDependencies(index) {
  const users = new Map()
  const remaining = new Map()
  const ready = []
  for (const { id, parent, requires } of index.values()) {
    const deps = new Set([parent, ...requires].filter((ref) => index.has(ref)))
    remaining.set(id, deps.size)
    if (!deps.size) ready.push(id)
    for (const dep of deps) {
      if (!users.has(dep)) users.set(dep, [])
      users.get(dep).push(id)
    }
  }
  for (const id of ready) {
    for (const user of users.get(id) ?? []) {
      remaining.set(user, remaining.get(user) - 1)
      if (!remaining.get(user)) ready.push(user)
    }
  }
  if (ready.length !== index.size) throw Error('Dependency cycle in build')
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

function patch(draft, previous, desired) {
  // Process new ancestors first. A survivor must leave a removed subtree
  // before deleting its old ancestor, even when it becomes a new root.
  for (const row of desired.values()) {
    const { id, parent, available } = row
    const old = previous.get(id)
    if (!old) draft.insert(row, { parent })
    else {
      if (old.parent !== parent) draft.move(id, { parent })
      if (!same({ ...old, parent, available }, row)) draft.replace(row)
      else if (old.available !== available) draft.setAvailable(id, available)
    }
  }
  for (const { id, parent } of previous.values()) {
    if (!desired.has(id) && (parent === null || desired.has(parent))) draft.remove(id)
  }
  // A move to the next fixed position leaves unplaced siblings in relative
  // order. Skip any sibling already moved ahead of the original cursor.
  const groups = new Map()
  for (const { id, parent } of draft.rows()) {
    if (!groups.has(parent)) groups.set(parent, { ids: [], cursor: 0, index: 0 })
    groups.get(parent).ids.push(id)
  }
  const placed = new Set()
  for (const { id, parent } of desired.values()) {
    const group = groups.get(parent)
    while (placed.has(group.ids[group.cursor])) group.cursor++
    if (group.ids[group.cursor] !== id) draft.move(id, { parent, index: group.index })
    placed.add(id)
    group.index++
  }
}

export function buildTree(tree, specs, policy) {
  if (!Array.isArray(specs)) throw Error('Expected a complete ordered array of feature specs')
  const objects = new Map()
  const rows = Array.from(specs, (spec) => compile(spec, objects))
  checkOutputOrders(
    rows.flatMap(({ variants }) =>
      variants.filter((variant) => variant.capability === 'step.i32.v2').map(({ data }) => data),
    ),
  )
  const desired = indexRows(rows)
  checkDependencies(desired)
  if (policy !== undefined) {
    const report = checkCompatibility(rows, policy)
    if (!report.ok)
      throw Object.assign(Error('Incompatible release ' + JSON.stringify(report.issues)), { report })
  }
  const current = tree.rows().map(normalizeTreeRow)
  const previous = indexRows(current)
  const added = new Map(objects)
  for (const { variants } of current) {
    for (const { assets } of variants) for (const { hash } of assets) added.delete(hash)
  }

  const before = tree.snapshot()
  const from = tree.version()
  if (same(current, rows))
    return { base: before, snapshot: before, delta: tree.delta(from), objects, added, changed: false }

  // Stage the entire edit privately. Only a verified delta touches the owner.
  const draft = createTree()
  try {
    draft.receive(before)
    patch(draft, previous, desired)
    if (!same(draft.rows().map(normalizeTreeRow), rows)) throw Error('Tree patch verification failed')
    const snapshot = draft.snapshot()
    const delta = draft.delta(from)
    if (tree.receive(delta).pending) throw Error('Tree patch missing predecessors')
    return { base: before, snapshot, delta, objects, added, changed: true }
  } finally {
    draft.dispose()
  }
}
