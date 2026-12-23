// JS target for future JSX lowering. Run trusted modules at build time only.
// Plans contain data for a fixed host vocabulary, never executable callbacks.
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { LoroDoc, decodeImportBlobMeta } from 'loro-crdt'

import { digest, revision, normalize, project } from './plan.mjs'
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

// Local authoring is additive. Snapshot bytes have peer history, and are
// deliberately excluded from plan identity. Divergent definitions for the
// same feature survive merge as separate keys so the compiler can flag them.
export async function snapshot(declarations, blobs = new Map()) {
  const doc = new LoroDoc()
  try {
    const catalog = doc.getMap('features')
    const seen = new Set()
    for (const item of declarations) {
      const row = await describe(item, blobs)
      if (seen.has(row.id)) throw Error('Duplicate feature ' + row.id)
      seen.add(row.id)
      catalog.set(row.id + ':' + revision(row), JSON.stringify(row))
    }
    return doc.export({ mode: 'snapshot' })
  } finally {
    doc.free()
  }
}

export function merge(snapshots, options) {
  const doc = new LoroDoc()
  try {
    for (const bytes of snapshots) {
      if (decodeImportBlobMeta(bytes, true).mode !== 'snapshot') throw Error('Expected a Loro snapshot')
      doc.import(bytes)
    }
    if (doc.isShallow()) throw Error('Incomplete authoring history')
    const rows = doc
      .getMap('features')
      .entries()
      .map(([key, value]) => {
        const row = JSON.parse(value)
        if (key !== row.id + ':' + revision(row) || !isDeepStrictEqual(row, normalize(row)))
          throw Error('Invalid declaration snapshot')
        return row
      })
    return { plan: project(rows, options), snapshot: doc.export({ mode: 'snapshot' }), blobs: new Map() }
  } finally {
    doc.free()
  }
}

export async function compile(declarations, options) {
  const files = new Map()
  const result = merge([await snapshot(declarations, files)], options)
  for (const group of result.plan.groups)
    for (const { hash } of group.assets) result.blobs.set(hash, files.get(hash))
  return result
}
