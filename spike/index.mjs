// JS target for future JSX lowering. Run trusted modules at build time only.
// Plans contain data for a fixed host vocabulary, never executable callbacks.
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

import { readCatalog, snapshotRows } from './catalog.mjs'
import { digest, normalize, project } from './plan.mjs'
export { digest, select, tick, verifyPlan } from './plan.mjs'

export const game = (...features) => features.flat()
export function feature(id, ...parts) {
  const first = parts[0]
  let options = {}
  if (parts.length && !Array.isArray(first) && !first?.kind) {
    if (
      !first ||
      Object.getPrototypeOf(first) !== Object.prototype ||
      !Object.keys(first).length ||
      Object.keys(first).some((k) => !['activate', 'start', 'end', 'alongside'].includes(k))
    )
      throw Error('Unknown options for ' + id)
    options = parts.shift()
  }
  const { activate = 'nextHeat', start = null, end = null, alongside } = options
  return { id, activate, start, end, alongside, parts: parts.flat() }
}

export const asset = (id, source, type) => ({
  kind: 'asset',
  id,
  source,
  ...(type !== undefined && type !== 'bytes' && { type }),
})
export const requires = (id) => ({ kind: 'requires', id })
export const impulse = (amount) => ({ kind: 'impulse', amount })
export const surface = (keepPercent) => ({ kind: 'surface', keepPercent })
export const attach = (to, trait) => ({ kind: 'attach', to, trait })

async function describe(item, blobs) {
  const { id, activate, start, end, alongside, parts } = item
  if (!Array.isArray(parts) || !isDeepStrictEqual(item, { id, activate, start, end, alongside, parts }))
    throw Error('Invalid feature ' + id)
  const row = { id, activate, start, end, alongside, requires: [], assets: [], systems: [] }
  for (const part of parts) {
    if (!part?.kind) throw Error(id + ': invalid declaration')
    if (part.kind === 'requires') {
      if (!isDeepStrictEqual(part, requires(part.id))) throw Error(id + ': invalid dependency')
      row.requires.push(part.id)
    } else if (part.kind === 'asset') {
      const { source, type } = part
      if (!isDeepStrictEqual(part, asset(part.id, source, type))) throw Error(id + ': invalid asset')
      if (!(source instanceof Uint8Array) && !(source instanceof URL && source.protocol === 'file:'))
        throw Error(id + ': assets must be file URLs or bytes')
      const bytes =
        source instanceof URL
          ? await readFile(source)
          : Buffer.isBuffer(source)
            ? Buffer.from(source)
            : new Uint8Array(source)
      const hash = digest(bytes)
      blobs.set(hash, bytes)
      row.assets.push({ id: part.id, hash, size: bytes.length, type })
    } else row.systems.push(part)
  }
  return normalize(row)
}

export async function snapshot(declarations, blobs = new Map()) {
  const rows = new Map()
  for (const item of declarations) {
    const row = await describe(item, blobs)
    if (rows.has(row.id)) throw Error('Duplicate feature ' + row.id)
    rows.set(row.id, row)
  }
  return snapshotRows(rows.values())
}

export function merge(snapshots, options) {
  const { rows, snapshot } = readCatalog(snapshots)
  return { plan: project(rows, options), snapshot, blobs: new Map() }
}

export async function compile(declarations, options) {
  const files = new Map()
  const result = merge([await snapshot(declarations, files)], options)
  for (const group of result.plan.groups)
    for (const { hash } of group.assets) result.blobs.set(hash, files.get(hash))
  return result
}
