// Trusted publisher only. Graph declarations carry no entry paths. Keep the
// JS and Wasm backends on the same checked integer semantics.
import { declarationsFrom } from './compiler.mjs'
import { buildEffect } from './effect-build.mjs'
import { digest } from './plan.mjs'
import { checkOutputOrders } from './steps.mjs'

export function compileSystems(path, { inputs, target, assetRoots } = {}) {
  if (target !== 'js' && target !== 'wasm' && target !== 'module')
    throw Error('Expected an explicit js or wasm system target, or module')
  const files = new Map()
  const seen = new Set()
  const specs = declarationsFrom(path, inputs, assetRoots).map(
    ({ id, parts, start, end, activate, alongside }) => {
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || seen.has(id))
        throw Error('Invalid or duplicate Stream system identifier')
      seen.add(id)
      if (activate !== 'nextHeat' || alongside !== undefined)
        throw Error(id + ': only heat-boundary systems are supported')
      const requires = [],
        assets = []
      let effect
      for (const part of parts) {
        if (part.kind === 'requires') requires.push(part.id)
        else if (part.kind === 'asset') {
          if (part.id === 'code') throw Error(id + ': reserved asset name code')
          if (!(part.source instanceof Uint8Array)) throw Error('Expected checked asset bytes')
          const bytes = new Uint8Array(part.source)
          assets.push({ id: part.id, bytes, ...(part.type !== undefined && { type: part.type }) })
        } else if (part.kind === (target === 'module' ? 'system' : 'effect') && !effect) effect = part
        else throw Error(id + ': unsupported or duplicate system directive ' + part.kind)
      }
      if (target === 'module') {
        if (!effect) throw Error(id + ': missing System')
        if (assets.some((a) => a.type !== 'json')) throw Error(id + ': System needs JSON inputs')
        assets.push({ id: 'code', bytes: new TextEncoder().encode(effect.source) })
        return {
          id,
          requires,
          start,
          end,
          variants: [{ capability: 'system.esm.v1', data: { trait: effect.trait }, assets }],
        }
      }
      if (!effect) throw Error(id + ': missing Effect')
      const { js, wasm } = buildEffect(effect.source, id + '.ts')
      const { parameter, output, order } = effect
      const spec = { id, requires, start, end }
      if (target === 'wasm') {
        assets.push({ id: 'code', bytes: wasm })
        if (output !== undefined)
          return {
            ...spec,
            variants: [{ capability: 'step.i32.v2', data: { output, order, parameter }, assets }],
          }
        return { ...spec, variants: [{ capability: 'step.i32.v1', data: parameter, assets }] }
      }
      if (output !== undefined) throw Error(id + ': named outputs require the wasm target')
      const entry = 'effects/' + id + '-' + digest(js) + '.js'
      files.set(entry, js.toString('utf8'))
      return { ...spec, variants: [{ capability: 'esm.v1', data: { entry, parameter }, assets }] }
    },
  )
  if (target === 'wasm') checkOutputOrders(specs.map((spec) => spec.variants[0].data))
  return { specs, files }
}
