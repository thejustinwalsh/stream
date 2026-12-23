import { readCatalog, rowKey, snapshotRows } from '../spike/catalog.mjs'
import { digest, normalize, project } from '../spike/plan.mjs'

// The site already ships the checked declarations in its plan. Reuse them so
// the browser experiment can change one byte without running a TS compiler.
export function paletteExperiment(release) {
  const groups = release.plan.groups
  const palette = normalize(groups.find((g) => g.id === 'Palette'))
  const glow = normalize(groups.find((g) => g.id === 'Glow'))
  const [asset] = palette.assets
  const [from, original] = release.objects[asset.hash]

  function build(to) {
    if (!Number.isInteger(to) || to < 0 || to > 255) throw Error('Expected one byte')
    const bytes = Uint8Array.of(from, to)
    const hash = digest(bytes)
    const edited = normalize({ ...palette, assets: [{ ...asset, hash, size: bytes.length }] })
    const snapshot = snapshotRows([glow, edited])
    const { rows } = readCatalog([snapshot])
    const plan = project(rows)
    const declarations = Object.fromEntries(rows.map((row) => [row.id, row]))
    const groups = Object.fromEntries(plan.groups.map((group) => [group.id, group]))
    const { revision, ...body } = plan
    const inputs = {
      file: { hash, value: [...bytes] },
      plan: { hash: revision, value: body },
    }
    for (const [id, row] of Object.entries(declarations)) {
      const key = rowKey(row)
      const dependencies = row.requires.map((ref) => groups[ref].revision)
      inputs[id + 'Key'] = { hash: key.slice(id.length + 1), key, value: row }
      inputs[id] = { hash: groups[id].revision, value: { row, dependencies } }
    }
    return { snapshot, inputs, release: { plan, objects: { [hash]: [...bytes] } } }
  }

  function authors(mode) {
    // Each export has its own peer history, even when its values are identical.
    const a = mode === 'split' ? [glow] : [glow, palette]
    const b =
      mode === 'split' ? [palette] : [mode === 'same' ? palette : build(original ^ 1).inputs.PaletteKey.value]
    return { a: snapshotRows(a), b: snapshotRows(b) }
  }

  return { original, build, authors }
}

export function inspectMerge(snapshots) {
  const { rows, snapshot } = readCatalog(snapshots)
  const keys = rows.map(rowKey).sort()
  try {
    return { keys, snapshot, plan: project(rows, { roots: ['Glow'] }) }
  } catch (error) {
    return { keys, snapshot, error: error.message }
  }
}
