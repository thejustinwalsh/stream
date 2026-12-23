import type { Trait } from 'koota'

type Registry = Record<string, Trait>
const reserved = ['feature', 'connect', 'traits', 'id', 'ids', 'then', 'constructor', 'prototype'] as const
export type StreamMembers<T> = T & Record<Extract<keyof T, (typeof reserved)[number]>, never>
export type StreamIdentity<T, Scope, Pins, Kebab> = {
  scope?: Scope
  ids?: Pins & Record<Exclude<keyof Pins, keyof T>, never>
  /** Split PascalCase names into lower-case words. A listed first word starts a dotted scope. */
  kebab?: Kebab
}
type Words<S extends string, Prefix extends string = ''> = string extends S
  ? string
  : S extends `${infer Head}${infer Tail}`
    ? Words<Tail, `${Prefix}${Head extends Lowercase<Head> ? Head : `-${Lowercase<Head>}`}`>
    : Prefix
type Scoped<Name extends string, Prefix extends string> = Name extends `${infer First}-${infer Rest}`
  ? First extends Prefix
    ? `${First}.${Rest}`
    : Name
  : Name
type NameOf<Key extends string, Kebab> = Kebab extends readonly string[]
  ? Scoped<Words<Uncapitalize<Key>>, Kebab[number]>
  : Key
export type WireId<Key, Scope, Pins, Kebab> = Key extends keyof Pins
  ? Pins[Key] & string
  : Scope extends string
    ? `${Scope}.${NameOf<Key & string, Kebab>}`
    : NameOf<Key & string, Kebab>

export function identifier(key: unknown) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key))
    throw Error('Invalid Stream identifier')
  return key
}

// A registry binds public Koota trait objects by identity. Compile the
// reverse lookup once without using a world or its numeric trait IDs.
export function traitNames(traits: Readonly<Registry>) {
  const names = new Map<Trait, string>()
  for (const [key, role] of Object.entries(traits)) {
    if (typeof role !== 'function' || !('schema' in role) || typeof role.setStorage !== 'function')
      throw Error('Expected a Koota trait for ' + key)
    if (names.has(role)) throw Error('Duplicate trait binding for ' + names.get(role) + ' and ' + key)
    names.set(role, identifier(key))
  }
  return names
}

function checkRecord(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw Error('Expected a plain Stream binding record')
}

// The compiler and host independently derive the same wire table from the
// public keys. An explicit ID preserves an existing release across a rename.
export function bindTraits<
  T extends Registry,
  Scope extends string | undefined,
  Pins extends Partial<Record<keyof T, string>>,
  Kebab extends readonly string[] | undefined,
>(registry: T, options: StreamIdentity<T, Scope, Pins, Kebab> = {}) {
  checkRecord(registry)
  checkRecord(options)
  const members = Object.freeze({ ...registry })
  const local = traitNames(members)
  const { scope, ids: pins = {}, kebab } = options
  checkRecord(pins)
  if (Object.keys(options).some((key) => key !== 'ids' && key !== 'scope' && key !== 'kebab'))
    throw Error('Unknown Stream identity option')
  if (scope !== undefined) identifier(scope)
  if (
    kebab !== undefined &&
    (!Array.isArray(kebab) || kebab.some((key) => !/^[a-z][a-z0-9]*$/.test(identifier(key))))
  )
    throw Error('Expected lower-case Stream scopes')
  for (const key of Object.keys(pins))
    if (!Object.hasOwn(members, key)) throw Error('Unknown Stream trait ' + key)

  const traits: Registry = {}
  const ids: Record<string, string> = {}
  for (const [type, key] of local) {
    if (reserved.some((name) => name === key)) throw Error('Reserved Stream member ' + key)
    let name = key
    if (kebab) {
      name = key.replace(/[A-Z]/g, (letter, index) => (index ? '-' : '') + letter.toLowerCase())
      if (kebab.includes(name.split('-', 1)[0])) name = name.replace('-', '.')
    }
    const wire = identifier(
      Object.hasOwn(pins, key) ? (pins as Record<string, string>)[key] : scope ? scope + '.' + name : name,
    )
    if (Object.hasOwn(traits, wire)) throw Error('Duplicate Stream identifier ' + wire)
    traits[wire] = type
    ids[key] = wire
  }
  function id(type: T[keyof T]) {
    const key = local.get(type)
    if (!key) throw Error('Unregistered Stream trait')
    return ids[key]
  }
  return {
    members,
    local,
    id,
    ids: Object.freeze(ids) as { readonly [K in keyof T]: WireId<K, Scope, Pins, Kebab> },
    traits: Object.freeze(traits) as { readonly [K in keyof T as WireId<K, Scope, Pins, Kebab>]: T[K] },
  }
}
