import {
  f16,
  f32,
  f64,
  i8,
  i16,
  i32,
  trait,
  u8,
  u16,
  u32,
  type NumericField,
  type TagTrait,
  type Trait,
} from 'koota'
import { identifier, traitNames } from './trait-bindings.js'
import { storage, storedNumber, type Storage } from './trait-storage.js'

const numeric = { f16, f32, f64, i8, i16, i32, u8, u16, u32 }
type Field = number | string | boolean | Readonly<{ type: Storage; value: number }>
export type TraitDefinition = Readonly<{ id: string; schema: Readonly<Record<string, Field>> }>

// A definition created from a typed host trait keeps that type in TypeScript.
// Only the ID and checked defaults travel between builds.
declare const sourceType: unique symbol
type HostDefinition<Id extends string, T extends Trait> = TraitDefinition & {
  readonly id: Id
  readonly [sourceType]?: T
}
type Default<F> = F extends number
  ? number
  : F extends string
    ? string
    : F extends boolean
      ? boolean
      : NumericField<number>
type Component<Row extends TraitDefinition> = typeof sourceType extends keyof Row
  ? NonNullable<Row[typeof sourceType]>
  : string extends keyof Row['schema']
    ? Trait
    : keyof Row['schema'] extends never
      ? TagTrait
      : Trait<{ -readonly [K in keyof Row['schema']]: Default<Row['schema'][K]> }>
type Resolved<D extends readonly TraitDefinition[]> = {
  readonly [Row in D[number] as Row['id']]: Component<Row>
}

const unsafe = new Set(['constructor', 'prototype', '__proto__'])
function record(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw Error('Expected a plain Stream trait record')
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || unsafe.has(key) || !desc.enumerable || !('value' in desc))
      throw Error('Invalid Stream trait field')
  }
  return value as Record<string, unknown>
}

function field(input: unknown, host: boolean): Field {
  if (typeof input === 'boolean' || typeof input === 'string') return input
  if (typeof input === 'number' && Number.isFinite(input) && !Object.is(input, -0)) return input
  if (input && typeof input === 'object') {
    // Koota exposes resolved numeric defaults on trait.schema. Match storage
    // by typed array identity, never by the constructor's spelling.
    let type: unknown
    let value: unknown
    if (host) {
      const descriptor = input as { array: unknown; shared: unknown; value: unknown }
      if (descriptor.shared === false && typeof descriptor.array === 'function') {
        type = storage.get(descriptor.array)
        value = descriptor.value
      }
    } else {
      const descriptor = record(input)
      if (Object.keys(descriptor).length === 2) {
        type = descriptor.type
        value = descriptor.value
      }
    }
    if (
      typeof type === 'string' &&
      Object.hasOwn(numeric, type) &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      !Object.is(value, -0)
    ) {
      const stored = storedNumber(type as Storage, value)
      if (!Object.is(stored, -0)) return Object.freeze({ type: type as Storage, value: stored })
    }
  }
  throw Error('Unsupported Stream trait default')
}

function definition(id: unknown, input: unknown, host: boolean): TraitDefinition {
  const name = identifier(id)
  if (unsafe.has(name)) throw Error('Invalid Stream trait ID')
  const fields = record(input)
  const schema: Record<string, Field> = {}
  for (const key of Object.keys(fields).sort()) {
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) throw Error('Invalid Stream trait field ' + key)
    schema[key] = field(fields[key], host)
  }
  return Object.freeze({ id: name, schema: Object.freeze(schema) })
}

/** Snapshot the data-only defaults of a tag or record trait for a release. */
export function traitDefinition<Id extends string, T extends Trait>(id: Id, type: T): HostDefinition<Id, T> {
  return definition(id, type.schema, true) as HostDefinition<Id, T>
}

function instantiate({ schema }: TraitDefinition) {
  const defaults: Record<string, string | number | boolean | NumericField<number>> = {}
  for (const [key, value] of Object.entries(schema))
    defaults[key] = typeof value === 'object' ? numeric[value.type](value.value) : value
  const type = trait(defaults)
  Object.freeze(type.schema)
  return type
}

/** Own one library per application, shared by all of its releases and worlds. */
export function createTraitLibrary(initial: Readonly<Record<string, Trait>> = {}) {
  const entries = new Map<string, { type: Trait; signature: string }>()
  const names = new Map<Trait, string>()

  function install(definitions: readonly TraitDefinition[], host?: Readonly<Record<string, Trait>>) {
    if (!Array.isArray(definitions)) throw Error('Expected Stream trait definitions')
    const pending = new Map<string, { spec: TraitDefinition; signature: string }>()
    for (const input of definitions) {
      const row = record(input)
      if (Object.keys(row).length !== 2) throw Error('Invalid Stream trait definition')
      const spec = definition(row.id, row.schema, false)
      const { id } = spec
      const signature = JSON.stringify(spec.schema)
      const previous = entries.get(id) ?? pending.get(id)
      if (previous && previous.signature !== signature) throw Error('Incompatible Stream trait ' + id)
      if (host && Object.hasOwn(host, id)) {
        if (JSON.stringify(traitDefinition(id, host[id]).schema) !== signature)
          throw Error('Incompatible Stream trait ' + id)
        const prior = entries.get(id)?.type
        const bound = names.get(host[id])
        if ((prior && prior !== host[id]) || (bound && bound !== id))
          throw Error('Conflicting host trait ' + id)
      }
      pending.set(id, { spec, signature })
    }

    // Construct every candidate before changing either index. A failing
    // constructor (e.g. unsupported f16 storage) cannot pin part of a batch.
    const result: Record<string, Trait> = {}
    for (const [id, { spec }] of pending)
      result[id] = entries.get(id)?.type ?? (host && Object.hasOwn(host, id) ? host[id] : instantiate(spec))
    for (const [id, { signature }] of pending) {
      entries.set(id, { type: result[id], signature })
      names.set(result[id], id)
    }
    return Object.freeze(result)
  }

  function bind<T extends Record<string, Trait>>(traits: T): Readonly<T> {
    const definitions = Array.from(traitNames(traits), ([type, id]) => traitDefinition(id, type))
    return install(definitions, traits) as Readonly<T>
  }

  function resolve<const D extends readonly TraitDefinition[]>(
    definitions: D,
    hosts?: Readonly<Record<string, Trait>>,
  ): Resolved<D> {
    if (hosts) traitNames(hosts)
    return install(definitions, hosts) as Resolved<D>
  }

  bind(initial)
  return Object.freeze({ bind, resolve })
}
export type TraitLibrary = ReturnType<typeof createTraitLibrary>
