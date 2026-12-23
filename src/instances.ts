import {
  $identifierPair,
  $internal,
  $relationPair,
  required,
  trait,
  type ConfigurableTrait,
  type Entity,
  type World,
} from 'koota'

/** Host-side bindings for one immutable placement revision. */
export type Placement = {
  readonly key: string
  readonly revision: string
  readonly traits: readonly ConfigurableTrait[]
}
export interface Instances {
  replace(placements: readonly Placement[]): void
  get(key: string): Entity | undefined
  clear(): void
  dispose(): void
}

// Even a full Koota handle can be recycled after its generation wraps.
const Token = trait(required<object>())
const Owners = trait(() => ({ count: 0 }))
type Entry = { revision: string; entity: Entity; token: object }

function owns(world: World, { entity, token }: Entry) {
  return world.has(entity) && world.get(entity, Token) === token
}

function configurable(item: ConfigurableTrait) {
  if (Array.isArray(item)) return item.length === 2 && typeof item[0] === 'function' && 'schema' in item[0]
  if (typeof item === 'function') return 'schema' in item && typeof item.setStorage === 'function'
  return item && typeof item === 'object' && ($identifierPair in item || $relationPair in item)
}

function validate(placements: readonly Placement[]) {
  if (!Array.isArray(placements)) throw TypeError('Expected Stream placements')
  const entries = new Map<string, Pick<Placement, 'revision' | 'traits'>>()
  for (const item of placements) {
    const { key, revision, traits } = item ?? {}
    if (typeof key !== 'string' || !key.trim() || typeof revision !== 'string' || !revision.trim())
      throw TypeError('Expected a nonempty placement key and revision')
    if (entries.has(key)) throw Error('Duplicate Stream placement ' + key)
    const bindings = Array.isArray(traits) ? [...traits] : []
    if (!bindings.length || !bindings.every(configurable))
      throw TypeError('Expected Koota traits for placement ' + key)
    entries.set(key, { revision, traits: bindings })
  }
  return entries
}

function atBoundary(world: World) {
  // Inside a walk, hook or outer defer, spawn only reserves a handle. We need
  // to observe the result of every initialization before removing old rows.
  if (world[$internal].deferDepth) throw Error('Replace Stream instances outside Koota deferred work')
}

/** One independent set per host feature. Replace synchronously at the host's
 * admission boundary, after the full selection and its dependencies are ready. */
export function createInstances(world: World): Instances {
  atBoundary(world)
  if (!world.has(Owners)) world.add(Owners)
  const owners = world.get(Owners)!
  owners.count++
  let target: World | undefined = world
  let active = new Map<string, Entry>()
  const staged = new Set<Entry>()

  function close() {
    target = undefined
    stop = undefined
    active.clear()
    staged.clear()
  }
  let stop: (() => void) | undefined = world.onRemove(Owners, close)

  function rollback(current: World) {
    // If a removal hook throws, keep the unfinished work for the next call.
    for (const entry of staged) {
      if (owns(current, entry)) current.destroy(entry.entity)
      staged.delete(entry)
    }
  }
  function replace(placements: readonly Placement[]) {
    const current = target
    if (!current) throw Error('Stream instances closed')
    atBoundary(current)
    const entries = validate(placements)
    rollback(current)
    const next = new Map<string, Entry>()
    try {
      // Reserve each handle before Koota fires any hooks. A throwing onAdd
      // can otherwise leave a live entity without returning its handle.
      current.defer(() => {
        for (const [key, { revision, traits }] of entries) {
          let entry = active.get(key)
          if (entry?.revision !== revision || !owns(current, entry)) {
            const token = {}
            entry = {
              revision,
              entity: current.spawn(Token(token), ...traits),
              token,
            }
            staged.add(entry)
          }
          next.set(key, entry)
        }
      })
      for (const entry of next.values())
        if (!owns(current, entry)) throw Error('Stream instance removed during activation')
      for (const [key, entry] of active)
        if (next.get(key) !== entry && owns(current, entry)) current.destroy(entry.entity)
    } catch (error) {
      rollback(current)
      throw error
    }
    staged.clear()
    active = next
  }
  return {
    replace,
    get(key) {
      const entry = active.get(key)
      return target && entry && owns(target, entry) ? entry.entity : undefined
    },
    clear() {
      if (target) replace([])
    },
    dispose() {
      if (!target) return
      replace([])
      stop?.()
      if (!--owners.count) target.remove(Owners)
      close()
    },
  }
}
