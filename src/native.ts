import { reportFailure } from './failures.js'
import { connectTree, type TreeConnection } from '../spike/connection.mjs'
import type { ProjectionRow } from '../spike/projection.mjs'

export type NativePin = { id: string; hash: string; size: number; names: string[] }
type Connection = Parameters<typeof connectTree>
type Source = Pick<Connection[1], 'read' | 'now' | 'onFailure'>

// A reader can use an archived executable only if its own compiled pin names
// it and the feature is still present and eligible. A deleted feature stays gone.
function forShell(tree: Connection[0], expected: Map<string, NativePin>, source: Source) {
  return {
    version: () => tree.version(),
    rows() {
      const rows = tree.rows() as ProjectionRow[]
      const index = new Map(rows.map((r) => [r.id, r]))
      return rows.map((row) => {
        const pin = expected.get(row.id)
        if (!pin) return row
        const original = row.variants.find((v) => v.capability === 'native.esm.v1')
        const archive = index.get('archive.' + row.id + '.' + pin.hash)
        const copy = archive?.variants.find((v) => v.capability === 'native.archive.v1')
        const variant =
          original?.assets[0]?.hash === pin.hash
            ? original
            : original && archive?.available && copy && archive.start == null && archive.end == null
              ? { ...copy, capability: 'native.esm.v1' }
              : undefined
        if (
          !variant ||
          variant.assets[0]?.hash !== pin.hash ||
          variant.assets[0].size !== pin.size ||
          variant.assets.length !== 1 ||
          variant.assets[0].id !== 'code'
        ) {
          reportFailure(source.onFailure, undefined, {
            stage: 'verify',
            code: 'invalid',
            feature: pin.id,
            asset: pin.hash,
          })
          throw Error('Shell needs its original release for ' + pin.id)
        }
        return { ...row, variants: [variant] }
      })
    },
  }
}

async function stage(tree: Connection[0], pins: readonly NativePin[], source: Source) {
  const expected = new Map(pins.map((p) => [p.id, p]))
  const names = new Set(pins.flatMap((p) => p.names))
  if (expected.size !== pins.length || names.size !== pins.reduce((n, p) => n + p.names.length, 0))
    throw Error('Duplicate native module')
  const verified = new Map<NativePin, Uint8Array<ArrayBuffer>>()
  const connection: TreeConnection = await connectTree(forShell(tree, expected, source), {
    ...source,
    operations: {
      'native.esm.v1': ({ id, assets, data }) => {
        const pin = expected.get(id)
        const bytes = assets.get('code')
        if (!pin || !bytes || assets.size !== 1 || bytes.byteLength !== pin.size)
          throw Error('Missing native module')
        // connectTree gives each operation its own exact-length copy of the
        // verified lease. Never retain or re-read the transport's buffer.
        if (!(bytes.buffer instanceof ArrayBuffer) || bytes.byteLength !== bytes.buffer.byteLength)
          throw Error('Expected owned module bytes')
        verified.set(pin, bytes as Uint8Array<ArrayBuffer>)
        return data
      },
    },
    read: async (hash, opts) => {
      if (!pins.some((p) => p.hash === hash && p.size === opts.size)) throw Error('Unexpected native module')
      return source.read(hash, opts)
    },
    canActivate: (plan) => plan.active.length === pins.length && plan.active.every((p) => expected.has(p.id)),
  })
  try {
    if (!(await connection.prepare(expected.keys())) || !connection.commit())
      throw Error('Native module closure unavailable')
    if (verified.size !== pins.length) throw Error('Missing verified native program')
    return { connection, verified }
  } catch (error) {
    await connection.dispose()
    throw error
  }
}

// Supply worker bytes without ever evaluating their top-level code on the UI thread.
export async function nativeWorkerProgram(tree: Connection[0], pin: NativePin, source: Source) {
  const { connection, verified } = await stage(tree, [pin], source)
  try {
    return verified.get(pin)!.buffer
  } finally {
    await connection.dispose()
  }
}

export async function openNativeGroups(tree: Connection[0], pins: readonly NativePin[], source: Source) {
  const { connection, verified } = await stage(tree, pins, source)
  const modules: Record<string, unknown> = Object.create(null)
  try {
    for (const [pin, bytes] of verified) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }))
      try {
        const group = await import(/* @vite-ignore */ url)
        for (const name of pin.names) {
          if (!Object.hasOwn(group, name)) throw Error('Missing export ' + name)
          modules[name] = group[name]
        }
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    return { modules: Object.freeze(modules), connection }
  } catch (error) {
    await connection.dispose()
    throw error
  }
}
