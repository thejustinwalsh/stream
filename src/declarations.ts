import { required, trait, type TagTrait, type Trait } from 'koota'
import { identifier as name, traitNames } from './trait-bindings.js'
import { traitDefinition } from './trait-library.js'

// A declaration uses Koota's public [trait, initializer] tuples. They stay
// ordered until lowering, so a feature can have several assets or edges.
export const Requires = trait(required<Trait>())
export const Alongside = trait(required<Trait>())
export const On = trait(required<Trait>())

// Koota tags have the same structural type. Only these two identities name
// an update policy, including when a host supplies its own unrelated tags.
declare const updatePolicy: unique symbol
type Policy<Name extends string> = TagTrait & { readonly [updatePolicy]: Name }
/** Apply changes when the host calls commit(LiveUpdate). */
export const LiveUpdate = trait() as Policy<'LiveUpdate'>
/** The default. Apply changes when the host calls commit(DeferredUpdate). */
export const DeferredUpdate = trait() as Policy<'DeferredUpdate'>
export type UpdatePolicy = typeof LiveUpdate | typeof DeferredUpdate
/** @deprecated Use LiveUpdate. */
export const NextFrame = LiveUpdate

// Keep existing plans, content revisions and simulation digests stable.
export function updateBoundary(policy: UpdatePolicy): Declaration['activate'] {
  if (policy === LiveUpdate) return 'nextFrame'
  if (policy === DeferredUpdate) return 'nextHeat'
  throw TypeError('Expected LiveUpdate or DeferredUpdate')
}

export const Window = trait(required<{ start?: number; end?: number }>())
export const Asset = trait({
  id: required<string>(),
  source: required<URL | Uint8Array>(),
  type: (): string | undefined => undefined,
})
export const Impulse = trait({ amount: required<number>() })
export const Surface = trait({ keepPercent: required<number>() })
/** A lazy pure producer. The compiler lowers the typed expression, never the Koota runtime. */
export const System = trait(required<(input: never) => unknown>())
/** Stream checks the inline step at build time. It cannot be supplied by a running game. */
export const Effect = trait({
  parameter: 0,
  /** Named i32 calculation. Omit for the legacy shared chain. */
  output: (): string | undefined => undefined,
  /** Ascending composition order within one named output. */
  order: (): number | undefined => undefined,
  step: required<(value: number, tick: number, parameter: number) => number>(),
})

export type Directive =
  | UpdatePolicy
  | ReturnType<
      | typeof Requires
      | typeof Alongside
      | typeof On
      | typeof Asset
      | typeof Window
      | typeof Impulse
      | typeof Surface
      | typeof System
      | typeof Effect
    >

type EffectPart = { kind: 'effect'; parameter: number; source: string; output?: string; order?: number }
type Part =
  | EffectPart
  | SystemPart
  | { kind: 'requires'; id: string }
  | { kind: 'asset'; id: string; source: URL | Uint8Array; type?: string }
  | { kind: 'impulse'; amount: number }
  | { kind: 'surface'; keepPercent: number }
  | { kind: 'attach'; to: string; trait: string }

type SystemPart = { kind: 'system'; source: string; trait: ReturnType<typeof traitDefinition> }
export type Declaration = {
  id: string
  activate: 'nextHeat' | 'nextFrame'
  start: number | null
  end: number | null
  alongside: string | undefined
  parts: Part[]
}
export type Feature<T extends Record<string, Trait>> = (
  role: T[keyof T],
  ...items: Directive[]
) => Declaration

function fields(input: unknown, ...allowed: string[]): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Reflect.ownKeys(input).some((k) => typeof k !== 'string' || !allowed.includes(k))
  )
    throw Error('Expected only ' + allowed.join(', '))
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw Error('Expected an integer in ' + min + '..' + max)
  return value
}

function setWindow(output: Declaration, value: unknown) {
  fields(value, 'start', 'end')
  const { start, end } = value
  if (start === undefined && end === undefined) throw Error('Empty activation window')
  if (start !== undefined) output.start = integer(start, -8.64e15, 8.64e15)
  if (end !== undefined) output.end = integer(end, -8.64e15, 8.64e15)
  if (output.start !== null && output.end !== null && output.start >= output.end)
    throw Error('Window start must precede end')
}

/** Resolve trait references inside one game. Neither entity nor trait IDs enter a release. */
export function declarations<T extends Record<string, Trait>>(
  traits: T,
  checkedEffects?: WeakSet<EffectPart | SystemPart>,
): Feature<T> {
  const keys = traitNames(traits)
  function resolve(role: unknown) {
    const id = keys.get(role as Trait)
    if (!id) throw Error('Unregistered Stream trait')
    return id
  }

  return function feature(role, ...items) {
    const id = resolve(role)
    const output: Declaration = {
      id,
      activate: 'nextHeat',
      start: null,
      end: null,
      alongside: undefined,
      parts: [],
    }
    const seen = new Set<Trait>()
    let policy: UpdatePolicy | undefined
    for (const item of items) {
      if (item === LiveUpdate || item === DeferredUpdate) {
        if (policy) throw Error(id + ': duplicate update policy')
        policy = item
        continue
      }
      if (!Array.isArray(item) || item.length !== 2) throw Error(id + ': expected a Stream trait tuple')
      const [type, value]: [Trait, unknown] = item
      if (type === Window || type === Alongside || type === On || type === Effect) {
        if (seen.has(type)) throw Error(id + ': duplicate directive')
        seen.add(type)
      }
      if (type === Window) setWindow(output, value)
      else if (type === Requires) output.parts.push({ kind: 'requires', id: resolve(value) })
      else if (type === Alongside) output.alongside = resolve(value)
      else if (type === On) {
        if (value === role) throw Error(id + ': cannot attach a trait to itself')
        output.parts.push({ kind: 'attach', to: resolve(value), trait: id })
      } else if (type === Asset) {
        fields(value, 'id', 'source', 'type')
        const { source, type: assetType } = value
        if (!(source instanceof Uint8Array) && !(source instanceof URL && source.protocol === 'file:'))
          throw Error(id + ': expected a file URL or bytes')
        if (assetType === 'module') throw Error(id + ': invalid asset type')
        output.parts.push({
          kind: 'asset',
          id: name(value.id),
          source,
          ...(assetType !== undefined && assetType !== 'bytes' && { type: name(assetType) }),
        })
      } else if (type === Impulse) {
        fields(value, 'amount')
        output.parts.push({ kind: 'impulse', amount: integer(value.amount, 0, 1600) })
      } else if (type === Surface) {
        fields(value, 'keepPercent')
        output.parts.push({ kind: 'surface', keepPercent: integer(value.keepPercent, 0, 100) })
      } else if (type === System) {
        if (!checkedEffects || typeof value !== 'string')
          throw Error(id + ': System requires a compiler-checked producer')
        const part: SystemPart = { kind: 'system', source: value, trait: traitDefinition(id, role) }
        checkedEffects.add(part)
        output.parts.push(part)
      } else if (type === Effect) {
        fields(value, 'parameter', 'step', 'output', 'order')
        if (!checkedEffects || typeof value.step !== 'string')
          throw Error(id + ': Effect requires an inline step checked by the Stream compiler')
        const part: EffectPart = {
          kind: 'effect',
          parameter: integer(value.parameter, -2147483648, 2147483647),
          source: value.step,
        }
        if (value.output !== undefined) {
          part.output = name(value.output)
          part.order = value.order === undefined ? 0 : integer(value.order, -2147483648, 2147483647)
        } else if (value.order !== undefined) throw Error(id + ': Effect.order requires a named output')
        checkedEffects.add(part)
        output.parts.push(part)
      } else throw Error(id + ': unsupported declaration trait')
    }
    const needsLive = seen.has(On) || seen.has(Alongside)
    if (policy === DeferredUpdate && needsLive) throw Error(id + ': On and Alongside require LiveUpdate')
    const effective = policy ?? (needsLive ? LiveUpdate : DeferredUpdate)
    if (effective === LiveUpdate && output.parts.some((p) => p.kind === 'impulse' || p.kind === 'surface'))
      throw Error(id + ': Impulse and Surface require DeferredUpdate')
    output.activate = updateBoundary(effective)
    return output
  }
}
