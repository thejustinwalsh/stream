import { errorObserver } from './failures.js'
import { trait, type Entity, type TagTrait, type Trait, type TraitRecord, type World } from 'koota'
import { loader, type Inputs, type Release as LoaderRelease, type Tuning } from '../spike/loader.mjs'
import {
  declarations,
  DeferredUpdate,
  LiveUpdate,
  updateBoundary,
  type UpdatePolicy,
} from './declarations.js'
import { bindTraits, type StreamIdentity, type StreamMembers } from './trait-bindings.js'
import type { AssetPool } from './asset-pool.js'
import { assetStage, type Prepared } from './asset-stage.js'

// Re-export Koota's original identities. Authoring restrictions are checked at
// the source boundary, so ordinary systems can still use the entire Koota API.
export * from 'koota'
export {
  Alongside,
  Asset,
  DeferredUpdate,
  Effect,
  Impulse,
  LiveUpdate,
  NextFrame,
  On,
  Requires,
  Surface,
  System,
  Window,
} from './declarations.js'
export type { Declaration, Directive, UpdatePolicy } from './declarations.js'
export { openRelease } from '../spike/http.mjs'
export type Release = LoaderRelease
export type Plan = Release['plan']

type Registry = Record<string, Trait>
export type Assets = Inputs & {
  bytes(id: string, group?: string): Uint8Array
  json(id: string, group?: string): unknown
  prepared(id: string, group?: string): unknown
  retainPrepared(id: string, group?: string): ReturnType<Prepared['retain']>
}
export type Decoders<T extends Registry> = {
  [K in keyof T]?: (assets: Assets, signal: AbortSignal) => TraitRecord<T[K]> | Promise<TraitRecord<T[K]>>
}
export type Options<T extends Registry> = Tuning & {
  assetPool?: Pick<AssetPool, 'prepare'>
  canActivate?(type: T[keyof T], plan: Plan, time: number): boolean
  retire?(type: T[keyof T], value: TraitRecord<T[keyof T]>): void | Promise<void>
}

// Only the tag identity is shared. Each connection counts demand inside its own world.
const tags = new WeakMap<Trait, TagTrait>()
export function Needs(type: Trait): TagTrait {
  let tag = tags.get(type)
  if (!tag) {
    tag = trait()
    tags.set(type, tag)
  }
  return tag
}

function access(input: Inputs, stage?: Prepared): Assets {
  function find(id: string, group?: string) {
    let found: Plan['groups'][number]['assets'][number] | undefined
    for (const g of input.plan.groups) {
      if (group && g.id !== group) continue
      for (const asset of g.assets) {
        if (asset.id !== id) continue
        if (found) throw Error('Ambiguous asset ' + id + ', specify its group')
        found = asset
      }
    }
    if (!found) throw Error('Missing asset ' + id)
    return found
  }
  const bytes = (id: string, group?: string) => input.blobs.get(find(id, group).hash)!
  function prepared(id: string, group?: string) {
    const file = find(id, group)
    if (!file.type || file.type === 'bytes') return input.blobs.get(file.hash)!
    return stage?.get(file)
  }
  function json(id: string, group?: string) {
    const file = find(id, group)
    if (file.type === 'json') return stage?.get(file)
    if (file.type && file.type !== 'bytes') throw Error('Expected JSON asset ' + id)
    return JSON.parse(new TextDecoder().decode(input.blobs.get(file.hash)))
  }
  const retainPrepared = (id: string, group?: string) => stage?.retain(find(id, group))
  return { ...input, bytes, prepared, retainPrepared, json }
}

type Binding = { type: Trait; target?: Trait; data: unknown; stage?: Prepared }
type Stop = () => void

// An effect owns only the traits it added. Seed existing members because onEnter
// only covers subsequent joins. A game-provided override survives removal.
function attach(world: World, target: Trait, { type, data }: Binding, register: (stop: Stop) => void) {
  const owned = new Set<Entity>()
  function add(e: Entity) {
    if (world.has(e, type)) return
    owned.add(e)
    world.add(e, type(data))
  }
  function remove(e: Entity) {
    if (!owned.has(e)) return
    if (world.has(e, type)) world.remove(e, type)
    // Query callbacks can defer this mutation until the callback returns.
    if (!world.has(e, type)) owned.delete(e)
  }
  // Register cleanup before any entity callbacks run. If a listener throws
  // halfway through seeding, a retry first removes the partial attachment.
  const stops: Stop[] = []
  register(() => {
    while (stops.length) stops.pop()!()
    for (const e of owned) remove(e)
    if (owned.size) throw Error('Deferred Stream attachment removal')
  })
  stops.push(world.onEnter([target], add))
  stops.push(world.onExit([target], remove))
  // An onRemove listener runs before Koota mutates the entity. onExit only
  // fires after the removal has succeeded, including for host overrides.
  stops.push(world.onExit([type], (e) => owned.delete(e)))
  for (const e of world.query(target).toArray()) add(e)
}

function attachment(input: Inputs, traits: Registry) {
  let target: Trait | undefined
  for (const group of input.plan.groups) {
    for (const op of group.systems) {
      if (op.kind !== 'attach') continue
      if (
        target ||
        group.id !== input.key ||
        op.trait !== input.key ||
        op.to === op.trait ||
        !Object.hasOwn(traits, op.to)
      )
        throw Error('Invalid attachment for ' + input.key)
      target = traits[op.to]
    }
  }
  return target
}

/** Bind traits by local name and optionally scope or preserve their release IDs. */
export function defineStream<
  T extends Registry,
  const Scope extends string | undefined = undefined,
  const Pins extends Partial<Record<keyof T, string>> = {},
  const Kebab extends readonly string[] | undefined = undefined,
>(registry: StreamMembers<T>, identity?: StreamIdentity<T, Scope, Pins, Kebab>) {
  const bindings = bindTraits<T, Scope, Pins, Kebab>(registry, identity)
  const { members, local, ids, id } = bindings
  const traits: Record<string, T[keyof T]> = bindings.traits
  const feature = declarations(traits)
  const Connected = trait()
  const keys = Object.keys(traits)

  async function connect(
    world: World,
    release: Release,
    decoders: Decoders<T> = {},
    options: Options<T> = {},
  ) {
    const stops: Stop[] = []
    const effects = new Map<string, Stop>()
    const published = new Set<Trait>()
    let installing: Trait | undefined
    const { canActivate, retire, assetPool, ...tuning } = options
    const workers = assetStage(assetPool)
    for (const key of Object.keys(decoders))
      if (!Object.hasOwn(members, key) || typeof decoders[key] !== 'function')
        throw Error('Unknown Stream decoder ' + key)
    const content = await loader<Binding>(release, {
      ...tuning,
      allowMissing: true,
      async prepare(input, signal, releasePending) {
        const { key } = input
        if (!Object.hasOwn(traits, key)) throw Error('Unregistered Stream trait ' + key)
        const type = traits[key]
        const target = attachment(input, traits)
        const field = local.get(type)!
        const decode = Object.hasOwn(decoders, field) ? decoders[field] : undefined
        const files = input.plan.groups.flatMap((g) => g.assets).filter((a) => a.type && a.type !== 'bytes')
        // A replacement needs this byte budget immediately, even if a custom
        // processor ignores abort. Once user decoding begins the lease is borrowed.
        let stage: Prepared | undefined
        if (files.length) {
          signal.addEventListener('abort', releasePending, { once: true })
          try {
            stage = await workers.acquire(files, input.blobs, signal)
          } finally {
            signal.removeEventListener('abort', releasePending)
          }
        }
        try {
          signal.throwIfAborted()
          if (!decode) {
            if (typeof type.schema === 'object' && !Object.keys(type.schema).length)
              return { type, target, data: undefined, stage }
            throw Error('Missing Stream decoder ' + key)
          }
          const data = await decode(access(input, stage), signal)
          if (data === undefined) throw Error('Empty Stream value for ' + key)
          return { type, target, data, stage }
        } catch (error) {
          stage?.release()
          throw error
        }
      },
      canActivate(key, plan, time) {
        const type = traits[key]
        if (
          world.has(type) &&
          !published.has(type) &&
          !plan.groups.some((g) => g.systems.some((op) => op.kind === 'attach'))
        )
          return false
        return !canActivate || canActivate(type, plan, time) === true
      },
      publish(key, current) {
        if (!current || current.target) withdraw(key)
        if (!current) return
        if (current.target) attach(world, current.target, current, (stop) => effects.set(key, stop))
        else {
          effects.get(key)?.()
          effects.delete(key)
          published.add(current.type)
          installing = current.type
          try {
            world.upsert(current.type, current.data)
          } catch (error) {
            if (!world.has(current.type)) published.delete(current.type)
            throw error
          } finally {
            installing = undefined
          }
        }
      },
      async retire({ value }) {
        try {
          await retire?.(value.type as T[keyof T], value.data as TraitRecord<T[keyof T]>)
        } finally {
          value.stage?.release()
        }
      },
    })

    const report = errorObserver(options.onError)
    let pending = Promise.resolve()
    let closing: Promise<void> | undefined
    function begin(load: () => Promise<void>) {
      try {
        pending = load()
      } catch (error) {
        pending = Promise.reject(error)
      }
      return pending
    }
    function demand(key: string, wanted: boolean) {
      if (closing) return
      // Koota hooks are synchronous. Keep the same rejection visible to ready().
      void begin(() => (wanted ? content.watch(key) : content.unwatch(key))).catch((error) =>
        report(error, key),
      )
    }
    if (world.has(Connected)) {
      await content.dispose()
      throw Error('This Stream is already connected to the world')
    }
    world.add(Connected)
    const existing = world.entities
    for (const key of keys) {
      const type = traits[key]
      const tag = Needs(type)
      let count = 0
      for (const entity of existing) if (world.has(entity, tag)) count++
      stops.push(
        world.onAdd(tag, () => {
          if (++count === 1) demand(key, true)
        }),
        world.onRemove(tag, () => {
          if (--count === 0) demand(key, false)
        }),
        world.onAdd(type, (entity) => {
          // Koota calls onRemove before the write, which a later listener
          // can still interrupt. A fresh host add confirms an override.
          if (type !== installing && world.has(entity, Connected)) published.delete(type)
        }),
      )
      if (count) demand(key, true)
    }
    function withdraw(key: string) {
      effects.get(key)?.()
      effects.delete(key)
      const type = traits[key]
      if (published.has(type)) {
        if (world.has(type)) world.remove(type)
        if (world.has(type)) throw Error('Deferred Stream withdrawal for ' + key)
        published.delete(type)
      }
    }
    function dispose() {
      if (closing) return closing
      // Do not start retiring borrowed handles while a throwing listener
      // can still leave one installed. A failed dispose remains retryable.
      try {
        for (const key of keys) withdraw(key)
      } catch (error) {
        return Promise.reject(error)
      }
      closing = content.dispose().finally(workers.dispose)
      for (const stop of stops.splice(0)) stop()
      world.remove(Connected)
      return closing
    }
    // A reset/destroy drops all traits and listeners. Cancel timers and pending
    // reads too, without mutating a world in the middle of its teardown.
    stops.push(
      world.onRemove(Connected, () => {
        if (closing) return
        stops.length = 0
        effects.clear()
        published.clear()
        closing = content.dispose().finally(workers.dispose)
        void closing.catch(report)
      }),
    )
    function commit(policy: UpdatePolicy) {
      return content[updateBoundary(policy)]()
    }
    return {
      ready: () => pending,
      update: (next: Release) => begin(() => content.update(next)),
      sync: () => begin(content.sync),
      settled: content.settled,
      /** Publish ready changes and withdrawals for this policy only. */
      commit,
      /** @deprecated Use commit(LiveUpdate). */
      nextFrame: () => commit(LiveUpdate),
      /** @deprecated Use commit(DeferredUpdate). */
      nextHeat: () => commit(DeferredUpdate),
      stats: content.stats,
      dispose,
    }
  }
  return Object.freeze({ ...members, feature, connect, traits: bindings.traits, ids, id })
}
