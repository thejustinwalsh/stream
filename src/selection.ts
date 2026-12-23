import type { Trait, TraitRecord } from 'koota'
import type { StreamJSON } from '../spike/projection.mjs'
import { identifier } from './trait-bindings.js'

const fields = Symbol('Stream.view')
const optional = Symbol('Stream.defer')
declare const opaque: unique symbol
type Leaf = Trait | string
type Field = Leaf | Selection | Deferred
type Shape = Readonly<Record<string, Field>>
export interface Selection<F extends Shape = Shape> {
  readonly [fields]: F
}
interface Deferred<L extends Leaf = Leaf> {
  readonly [optional]: L
}
export type ViewRef<S extends Selection> = { readonly [opaque]: S }
type Value<F> = F extends Selection
  ? ViewRef<F>
  : F extends Deferred<infer L>
    ? { readonly status: 'ready'; readonly data: Value<L> } | { readonly status: 'unavailable' }
    : F extends Trait
      ? Readonly<TraitRecord<F>>
      : StreamJSON
export type Selected<S extends Selection> =
  S extends Selection<infer F>
    ? {
        readonly [P in keyof F]: Value<F[P]>
      }
    : never
const references = new WeakMap<object, { selection: Selection; value: unknown }>()
export function view<const F extends Shape>(selection: F): Selection<F> {
  return Object.freeze({ [fields]: Object.freeze({ ...selection }) })
}
export function defer<const L extends Leaf>(leaf: L): Deferred<L> {
  return Object.freeze({ [optional]: leaf })
}
export function readView<S extends Selection>(selection: S, ref: ViewRef<NoInfer<S>>): Selected<S> {
  const current = references.get(ref)
  if (!current || current.selection !== selection) throw Error('Wrong Stream view reference')
  return current.value as Selected<S>
}
export function isSelection(value: unknown): value is Selection {
  return !!value && typeof value === 'object' && Object.hasOwn(value, fields)
}

// Only collect roots. TreeConnection owns the complete parent/requires closure,
// transitive ordering, capability choice, deduplicated transfers and validation.
export function selectionPlan(selection: Selection, traits: ReadonlyMap<Trait, string>) {
  const roots = new Set<string>()
  const required = new Set<string>()
  type Lookup = (id: string) => StreamJSON | undefined
  function compile(input: Selection) {
    const entries = Object.entries(input[fields]).map(([key, term]) => {
      if (isSelection(term)) {
        const child = compile(term)
        return [
          key,
          (get: Lookup) => {
            const ref = Object.freeze({})
            references.set(ref, { selection: term, value: child(get) })
            return ref
          },
        ] as const
      }
      const soft = term !== null && typeof term === 'object' && optional in term
      const token = soft ? term[optional] : term
      const id = typeof token === 'string' ? identifier(token) : traits.get(token)
      if (!id) throw Error('Unknown Stream selection field ' + key)
      roots.add(id)
      if (!soft) required.add(id)
      return [
        key,
        (get: Lookup) => {
          const data = get(id)
          if (!soft) return data
          return data === undefined
            ? Object.freeze({ status: 'unavailable' })
            : Object.freeze({ status: 'ready', data })
        },
      ] as const
    })
    return (get: Lookup): unknown =>
      Object.freeze(Object.fromEntries(entries.map(([key, read]) => [key, read(get)])))
  }
  const snapshot = compile(selection)
  return { roots, required, snapshot }
}
