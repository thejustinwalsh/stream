import { normalizeTreeRow } from '../spike/projection.mjs'

// The projection contains only the chosen variant. Count declarations in
// fallback and blocked variants too, without retaining any variant data.
export function inventory(rows, graph) {
  const selected = new Set()
  for (const node of graph.nodes) {
    if (node.status !== 'eligible') continue
    for (const asset of node.assets) selected.add(asset.hash)
  }

  const objects = new Map()
  let references = 0
  let bytes = 0
  let selectedBytes = 0
  for (const row of rows) {
    let feature
    try {
      feature = normalizeTreeRow(row)
    } catch {
      // Quarantine an invalid declaration just as the graph inspector does.
      continue
    }
    for (const variant of feature.variants) {
      for (const { hash, size, type = 'bytes', id } of variant.assets) {
        let file = objects.get(hash)
        if (!file) {
          file = {
            hash,
            size,
            types: new Set(),
            features: new Set(),
            ids: new Set(),
            selected: selected.has(hash),
          }
          objects.set(hash, file)
          bytes += size
          if (!Number.isSafeInteger(bytes)) throw Error('Stream inventory exceeds safe byte count')
          if (file.selected) selectedBytes += size
        }
        if (file.size !== size) throw Error('Conflicting sizes for ' + hash)
        file.types.add(type)
        file.features.add(feature.id)
        file.ids.add(id)
        references++
      }
    }
  }
  const files = Array.from(objects.values(), (file) => ({
    ...file,
    types: [...file.types].sort(),
    features: [...file.features].sort(),
    ids: [...file.ids].sort(),
  }))
  files.sort((a, b) => b.size - a.size || (a.hash < b.hash ? -1 : 1))
  return { files, references, bytes, selectedBytes }
}

// Revisions cover selected variants and their dependencies. Blocked nodes
// lack a revision, so compare their edges, windows and object hashes too.
function features({ graph, inventory }) {
  const hashes = new Map()
  for (const file of inventory.files) {
    for (const id of file.features) {
      if (!hashes.has(id)) hashes.set(id, [])
      hashes.get(id).push(file.hash)
    }
  }
  const result = new Map()
  for (const { id, revision, reason, parent, requires, start, end } of graph.nodes) {
    // An authored node blocked by a missing prerequisite has an edge to it.
    // The placeholder for the absent ID has no edges and isn't a feature.
    if (reason === 'missing' && !parent && !requires.length) continue
    result.set(id, JSON.stringify([revision, reason, parent, requires, start, end, hashes.get(id)]))
  }
  return result
}

function uniqueBytes(build, other) {
  const shared = new Set(other.inventory.files.map((file) => file.hash))
  let bytes = 0
  for (const { hash, size } of build.inventory.files) if (!shared.has(hash)) bytes += size
  return bytes
}

export function compareBuilds(live, canary) {
  const before = features(live)
  const after = features(canary)
  const added = []
  const removed = []
  const changed = []
  for (const [id, value] of after) {
    if (!before.has(id)) added.push(id)
    else if (before.get(id) !== value) changed.push(id)
  }
  for (const id of before.keys()) if (!after.has(id)) removed.push(id)
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    addedBytes: uniqueBytes(canary, live),
    removedBytes: uniqueBytes(live, canary),
  }
}
