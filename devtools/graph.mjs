// A point-in-time view of the authored graph. Never attach a row, its payload
// or an operation result to the report shared with the inspector.
import { projectTree } from '../spike/projection.mjs'

const identifier = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)

function declaredCapabilities(rows) {
  const capabilities = new Set()
  for (const row of rows) {
    if (!Array.isArray(row?.variants)) continue
    for (const variant of row.variants) {
      const name = variant?.capability
      if (typeof name === 'string' && /^[!-~]{1,128}$/.test(name)) capabilities.add(name)
    }
  }
  return capabilities
}

export function graphFromRows(rows, { now = 0, capabilities, processors, roots, sequence = null } = {}) {
  if (sequence !== null && (!Number.isSafeInteger(sequence) || sequence < 1))
    throw TypeError('Expected a positive Stream sequence')
  const projection = projectTree(rows, {
    now,
    processors,
    capabilities: capabilities === undefined ? declaredCapabilities(rows) : capabilities,
  })
  const selected = new Map(projection.active.map((feature, order) => [feature.id, { feature, order }]))
  const blocked = new Map(projection.blocked.map(({ id, reason }) => [id, reason]))
  const definitions = new Map(rows.map((row) => [typeof row?.id === 'string' ? row.id : '', row]))
  const wanted = new Set(typeof roots === 'string' ? [roots] : roots)
  const missing = new Set()
  for (const id of wanted) {
    if (!identifier(id)) throw TypeError('Invalid root identifier')
    if (!definitions.has(id)) missing.add(id)
  }

  const nodes = new Map()
  function describe(id, row, reason) {
    const { feature, order } = selected.get(id) ?? {}
    const capability = feature?.capability
    const named =
      capability === 'step.i32.v2' &&
      identifier(feature.data?.output) &&
      Number.isSafeInteger(feature.data.order)
    return {
      id,
      parent: row?.parent ?? null,
      requires: [...(row?.requires ?? [])].sort(),
      capability: capability && !/[:/\\]/.test(capability) ? capability : null,
      ...(named && { output: feature.data.output, outputOrder: feature.data.order }),
      revision: feature?.revision ?? null,
      status: feature ? 'eligible' : 'blocked',
      reason: reason ?? null,
      order: order ?? null,
      demanded: roots === undefined,
      assets: feature?.assets ?? [],
      start: row?.start ?? null,
      end: row?.end ?? null,
    }
  }
  for (const [id, row] of definitions) {
    const reason = blocked.get(id)
    // Do not copy unchecked fields or choose between duplicate definitions.
    const node = describe(id, reason === 'invalid' || reason === 'duplicate' ? null : row, reason)
    nodes.set(id, node)
    if (node.parent && !definitions.has(node.parent)) missing.add(node.parent)
    for (const dep of node.requires) if (!definitions.has(dep)) missing.add(dep)
  }
  for (const id of [...missing].sort()) nodes.set(id, describe(id, null, 'missing'))
  // A malformed ID may itself contain a URL or free-form data. Give the
  // quarantined row a valid, unambiguous placeholder in the inspector.
  let invalid = 0
  for (const node of nodes.values()) {
    if (identifier(node.id)) continue
    do node.id = 'invalid.' + ++invalid
    while (nodes.has(node.id))
  }

  // Intent extends through blocked branches. A Set traversal terminates even
  // for cycles and lets the user see the missing prerequisite of a root.
  for (const id of wanted) {
    const node = nodes.get(id)
    node.demanded = true
    if (node.parent) wanted.add(node.parent)
    for (const dep of node.requires) wanted.add(dep)
  }
  return {
    schema: 1,
    revision: projection.revision,
    sequence,
    at: now,
    nextChange: projection.nextChange,
    nodes: [...nodes.values()],
  }
}

export function toDot(graph) {
  const quote = JSON.stringify
  const lines = ['digraph Stream {', '  rankdir=LR;', '  node [shape=box];']
  for (const node of graph.nodes) {
    const id = quote(node.id)
    const label = [node.id, node.reason ?? node.capability ?? node.activate, node.output]
      .filter(Boolean)
      .join('\n')
    const color = node.reason ? 'firebrick' : node.demanded ? 'black' : 'gray'
    lines.push(`  ${id} [label=${quote(label)}, color="${color}"];`)
    if (node.parent) lines.push(`  ${quote(node.parent)} -> ${id} [label="parent"];`)
    for (const dep of node.requires) lines.push(`  ${quote(dep)} -> ${id} [label="requires"];`)
    if (node.alongside) lines.push(`  ${quote(node.alongside)} -> ${id} [label="alongside", style=dashed];`)
  }
  return [...lines, '}'].join('\n')
}
