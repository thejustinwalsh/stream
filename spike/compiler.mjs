import * as koota from 'koota'
import { types } from 'node:util'
import { fileURLToPath } from 'node:url'
import * as directives from '../dist/declarations.js'
import { bindTraits } from '../dist/trait-bindings.js'
import { storage, storedNumber } from '../dist/trait-storage.js'
import * as data from './index.mjs'
import { inspectGraph } from './purity.mjs'
import { checkDependencies } from './tree-build.mjs'

// Syntax selects from an explicit allowlist. The graph supplies no executable
// imports, and the trusted host always supplies the actual constructors.
const checkedEffects = new WeakSet()
const checkedFeatures = new WeakSet()
const constructors = {
  ...data,
  ...koota,
  ...directives,
  defineStream(registry, options) {
    const { members, traits } = bindTraits(registry, options)
    const declare = directives.declarations(traits, checkedEffects)
    return {
      members,
      feature(...args) {
        const row = declare(...args)
        checkedFeatures.add(row)
        return row
      },
    }
  },
}
// Koota converts numeric defaults immediately. Check the source value before
// a narrow integer column can wrap it into a different, apparently valid ID.
for (const type of storage.values()) {
  const check = (n) => storedNumber(type, n)
  constructors[type] = (value) => koota[type](Array.isArray(value) ? value.map(check) : check(value))
}
const bufferOf = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get

// A trusted host may resolve files or a calendar into explicit, flat inputs.
// Copy bytes before the first await and never call input accessors.
function snapshot(inputs) {
  if (!inputs || types.isProxy(inputs) || Object.getPrototypeOf(inputs) !== Object.prototype)
    throw Error('Expected plain Stream inputs')
  const result = new Map()
  for (const key of Object.keys(inputs)) {
    const { value } = Object.getOwnPropertyDescriptor(inputs, key)
    if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
      result.set(key, value)
    else if (types.isUint8Array(value) && !types.isSharedArrayBuffer(bufferOf.call(value)))
      result.set(key, new Uint8Array(value))
    else throw Error('Expected scalar or byte input for ' + key)
  }
  return result
}

export function declarationsFrom(path, inputs = {}, assetRoots) {
  const lower = inspectGraph(path instanceof URL ? fileURLToPath(path) : path, undefined, assetRoots)
  const declarations = lower(constructors, snapshot(inputs))
  if (!Array.isArray(declarations)) throw Error('Expected a feature array')
  // The legacy graph syntax also accepts plain data records. A record claiming
  // to be an effect must have come through the checked Effect intrinsic.
  for (const item of declarations) {
    if (!Array.isArray(item?.parts)) continue
    for (const part of item.parts)
      if ((part?.kind === 'effect' || part?.kind === 'system') && !checkedEffects.has(part))
        throw Error('Expected an inline Effect step checked by the Stream compiler')
  }
  return declarations
}

export async function compileGraph(path, { inputs, roots, assetRoots } = {}) {
  return data.compile(declarationsFrom(path, inputs, assetRoots), { roots })
}

// The application can supply dependency targets in a separate build. Preserve
// authored order here, and never discard a directive the result cannot express.
export function compileDependencies(path, { inputs } = {}) {
  const rows = declarationsFrom(path, inputs, [])
  const index = new Map()
  for (const row of rows) {
    if (!checkedFeatures.has(row)) throw Error('Expected a defineStream feature')
    const { id, activate, start, end, alongside, parts } = row
    if (
      activate !== 'nextHeat' ||
      start !== null ||
      end !== null ||
      alongside !== undefined ||
      parts.some((part) => part.kind !== 'requires')
    )
      throw Error(id + ': only Requires directives are supported')
    const requires = parts.map((part) => part.id)
    if (index.has(id)) throw Error('Duplicate feature ' + id)
    if (new Set(requires).size !== requires.length) throw Error(id + ': duplicate dependency')
    index.set(id, { id, requires })
  }
  checkDependencies(index)
  return new Map(Array.from(index, ([id, row]) => [id, row.requires]))
}
