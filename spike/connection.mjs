import { createScope } from '../dist/scope.js'
import { isSelection, selectionPlan } from '../dist/selection.js'
import { traitNames } from '../dist/trait-bindings.js'
import { stream } from '../dist/runtime.js'
import { assetStage } from '../dist/asset-stage.js'
import { reportFailure } from '../dist/failures.js'
import { objects } from './objects.mjs'
import { projectTree } from './projection.mjs'
import { revision } from './plan.mjs'
import { integerSteps, compileStep, composeOutputs } from './steps.mjs'
import { loadSystem } from './system-module.mjs'
import { createTraitLibrary } from '../dist/trait-library.js'
import { storedNumber } from '../dist/trait-storage.js'

const moduleCapability = 'system.esm.v1'

function immutable(value, depth = 0) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return value
  if (depth > 128 || typeof value !== 'object') throw TypeError('Expected JSON operation result')
  const copy = (entry) => immutable(entry, depth + 1)
  if (Array.isArray(value)) return Object.freeze(Array.from(value, copy))
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    throw TypeError('Expected plain operation result')
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, v]) => [key, copy(v)])))
}
const empty = immutable({ active: [], blocked: [], revision: revision([]), nextChange: null })
const inputs = (node) => (node.parent === null ? node.requires : [node.parent, ...node.requires])

// Resolve the structural closure before computing the activation clock.
// Include scheduled and currently blocked ancestors so their next opening
// invalidates a staged plan. A deadline on a cold sibling must not do so.
function scopedRows(rows, demand, required, onFailure) {
  if (demand === undefined) return rows
  const definitions = new Map(rows.map((row) => [row?.id, row]))
  // A declared but blocked row can become eligible later. A required
  // identifier absent from the release cannot be fixed by retrying commit.
  for (const id of required ?? []) {
    if (definitions.has(id)) continue
    const error = Error('Stream selection unavailable: missing required feature ' + id)
    reportFailure(onFailure, error, { stage: 'plan', code: 'invalid', feature: id })
    throw error
  }
  const scope = new Set(demand)
  for (const id of scope) {
    const row = definitions.get(id)
    if (typeof row?.parent === 'string') scope.add(row.parent)
    if (Array.isArray(row?.requires)) for (const dep of row.requires) scope.add(dep)
  }
  // Keep original order and duplicate definitions for projection validation.
  return rows.filter((row) => scope.has(row?.id))
}

// All eligible rows are ordered already. One reverse pass adds exactly the
// prerequisites of the roots in demand, even when roots are far apart.
function demanded(active, roots) {
  if (roots === undefined) return active
  const wanted = new Set(typeof roots === 'string' ? [roots] : roots)
  for (let i = active.length - 1; i >= 0; --i) {
    if (wanted.has(active[i].id)) for (const id of inputs(active[i])) wanted.add(id)
  }
  return active.filter(({ id }) => wanted.has(id))
}

async function materialize(rows, projection, previous, leases, handlers, onFailure, signal) {
  const blocked = [...projection.blocked]
  const values = new Map()
  const systems = new Map()
  const modules = new Map()
  const active = []
  // Reuse evaluated code only while referenced by the old or incoming plan.
  const compiled = new Map()
  if (previous) for (const mod of previous.modules.values()) compiled.set(mod.hash, mod.execute)
  const reusable = new Map(previous?.plan.active.map((node) => [node.id, node.revision]))
  for (const node of rows) {
    const { id, capability, revision: key } = node
    const dependencies = inputs(node)
    const lease = leases.get(id)
    let reason
    if (dependencies.some((dep) => !values.has(dep))) reason = 'dependency'
    else if (!lease) reason = 'delivery'
    else if (reusable.get(id) === key) {
      values.set(id, previous.values.get(id))
      if (previous.systems.has(id)) systems.set(id, previous.systems.get(id))
      if (previous.modules.has(id)) modules.set(id, previous.modules.get(id))
    } else {
      try {
        const context = {
          id,
          data: immutable(node.data),
          dependencies: new Map(dependencies.map((dep) => [dep, values.get(dep)])),
          assets: new Map(
            node.assets.filter((a) => !a.type).map((a) => [a.id, new Uint8Array(lease.blobs.get(a.hash))]),
          ),
          prepared: new Map(lease.prepared),
        }
        let value
        if (capability === moduleCapability) {
          if (context.assets.size !== 1 || node.assets.some((a) => a.id !== 'code' && a.type !== 'json'))
            throw Error('Expected only system code and JSON inputs')
          signal.throwIfAborted()
          const hash = node.assets.find((a) => a.id === 'code' && !a.type)?.hash
          if (!hash) throw Error('Missing system module')
          const execute = compiled.get(hash) ?? (await loadSystem(context.assets.get('code')))
          compiled.set(hash, execute)
          signal.throwIfAborted()
          const assets = immutable(Object.fromEntries(context.prepared))
          const bindings = Object.fromEntries(context.dependencies)
          if (node.data?.bindings) {
            for (const [name, target] of Object.entries(node.data.bindings)) {
              if (!context.dependencies.has(target) || Object.hasOwn(bindings, name))
                throw Error('Invalid system binding')
              Object.defineProperty(bindings, name, {
                value: context.dependencies.get(target),
                enumerable: true,
              })
            }
          }
          const inputs = immutable(bindings)
          const def = context.data?.trait
          if (!def?.id || !def.schema) throw Error('Missing system output trait')
          const fields = Object.entries(def.schema)
          const run = (frame) => {
            const result = execute({ assets, dependencies: inputs, frame })
            if (
              !result ||
              typeof result !== 'object' ||
              Array.isArray(result) ||
              Object.keys(result).length !== fields.length
            )
              throw Error('Incompatible system output')
            // A system may return an existing frozen input. Copy once and
            // round each typed scalar before dependencies or placements read it.
            const output = { ...result }
            for (const [key, initial] of fields) {
              if (!Object.hasOwn(output, key)) throw Error('Incompatible system output')
              const field = output[key]
              if (typeof initial === 'object') output[key] = storedNumber(initial?.type, field)
              else if (
                typeof field !== typeof initial ||
                (typeof field === 'number' && !Number.isFinite(field))
              )
                throw Error('Incompatible system output')
            }
            return Object.freeze(output)
          }
          value = run(null)
          modules.set(id, { run, def, hash, execute })
        } else value = handlers.get(capability)(context)
        if (typeof value?.then === 'function') {
          void Promise.resolve(value).catch(() => {})
          throw TypeError('Stream operations must return synchronously')
        }
        if (Object.hasOwn(integerSteps, capability)) {
          const code = node.assets.find((a) => a.id === 'code')
          const named = capability === 'step.i32.v2'
          const step = compileStep(lease.blobs.get(code?.hash), named ? value.parameter : value)
          systems.set(id, named ? { step, output: value.output, order: value.order } : { step })
        }
        values.set(id, immutable(value))
      } catch (error) {
        signal.throwIfAborted()
        modules.delete(id)
        reason = 'operation'
        reportFailure(onFailure, error, { stage: 'decode', code: 'exception', feature: id, revision: key })
      }
    }
    if (reason) {
      blocked.push({ id, reason })
      lease?.release()
      leases.delete(id)
    } else {
      const system = systems.get(id)
      active.push({
        id,
        capability,
        index: node.index,
        revision: key,
        ...(system?.output !== undefined && { output: system.output, order: system.order }),
      })
    }
  }
  return {
    values,
    systems,
    modules,
    steps: [...systems.values()],
    plan: immutable({
      active,
      blocked,
      nextChange: projection.nextChange,
      revision: revision(active.map((n) => n.revision)),
    }),
  }
}

export async function connectTree(
  tree,
  {
    operations,
    read,
    now = Date.now,
    canActivate,
    maxBytes = 32 * 1024 * 1024,
    concurrency = 3,
    onFailure,
    stepBuffer,
    stepBuffers,
    assetPool,
    processors,
    modules = false,
    library,
    traits = {},
    roots: hostRoots = [],
  },
) {
  const mandatory = new Set(typeof hostRoots === 'string' ? [hostRoots] : hostRoots)
  const names = traitNames(traits)
  const types = modules ? (library ?? createTraitLibrary()) : undefined
  const columns = { ...stepBuffers }
  const idle = composeOutputs([], stepBuffer, columns)
  const handlers = new Map(Object.entries(operations))
  if ([...handlers.values()].some((fn) => typeof fn !== 'function')) throw TypeError('Invalid operation')
  // A receipt covers the ABI and code hash. Registering another decoder under
  // this name could produce the same parameter but omit the simulation step.
  for (const [name, operation] of Object.entries(integerSteps))
    if (handlers.has(name) && handlers.get(name) !== operation)
      throw TypeError('Reserved Stream operation ' + name)
  const capabilities = new Set(handlers.keys())
  if (capabilities.has(moduleCapability)) throw Error('Reserved Stream operation ' + moduleCapability)
  if (modules === true) capabilities.add(moduleCapability)
  const resources = objects({ maxBytes, concurrency, onFailure, copy: true })
  const workers = assetStage(assetPool)
  const key = 'projection'
  let seq = 0,
    pending
  const kernel = await stream({
    async prepare(ticket, signal) {
      // Superseded proposals retire in the pool's next microtask. Return
      // their reservations before admitting the next set of roots.
      await Promise.resolve()
      signal.throwIfAborted()
      const job = pending
      if (job?.ticket !== ticket) throw Error('Superseded projection')
      const { projection, rows } = job
      const leases = new Map()
      const release = () => {
        for (const lease of leases.values()) lease.release()
        leases.clear()
      }
      signal.addEventListener('abort', release, { once: true })
      try {
        await Promise.all(
          rows.map(async (node) => {
            try {
              const lease = await resources.acquire(node.assets, read, signal, {
                feature: node.id,
                revision: node.revision,
              })
              const typed = node.assets.filter((a) => a.type)
              if (!typed.length) {
                if (signal.aborted) lease.release()
                else leases.set(node.id, lease)
                return
              }
              // An injected processor may ignore cancellation. Make the raw lease
              // releasable immediately when this proposal is superseded.
              if (signal.aborted) {
                lease.release()
                return
              }
              leases.set(node.id, lease)
              try {
                const staged = await workers.acquire(typed, lease.blobs, signal)
                if (signal.aborted) {
                  staged.release()
                  return
                }
                leases.set(node.id, {
                  blobs: lease.blobs,
                  prepared: new Map(typed.map((a) => [a.id, staged.get(a)])),
                  retain(id) {
                    const file = typed.find((asset) => asset.id === id)
                    return file && staged.retain(file)
                  },
                  release() {
                    staged.release()
                    lease.release()
                  },
                })
              } catch (error) {
                if (leases.delete(node.id)) lease.release()
                reportFailure(
                  onFailure,
                  error,
                  { stage: 'decode', code: 'exception', feature: node.id, revision: node.revision },
                  signal,
                )
              }
            } catch {
              // The object pool reports the failed digest once. Materialization
              // prunes every consumer without invalidating independent branches.
            }
          }),
        )
        signal.throwIfAborted()
        const previous = view.get(key)
        const value = await materialize(rows, projection, previous, leases, handlers, onFailure, signal)
        signal.throwIfAborted()
        // Fuse before commit. A staged replacement never invokes the batch
        // or mutates the host column. An unrelated edit reuses the program.
        const sameSteps =
          previous?.steps.length === value.steps.length &&
          value.steps.every((fn, i) => previous.steps[i] === fn)
        const program = sameSteps ? previous.program : composeOutputs(value.steps, stepBuffer, columns)
        job.plan = value.plan
        job.modules = value.modules
        job.program = program
        return { ...value, program, release, leases }
      } catch (error) {
        release()
        throw error
      } finally {
        signal.removeEventListener('abort', release)
      }
    },
    dispose: (value) => value.release(),
  })
  const view = kernel.view()
  const plan = () => view.get(key)?.plan ?? empty

  function fresh(job) {
    if (pending !== job) return false
    const time = now()
    const next = job.projection.nextChange
    if (!Number.isSafeInteger(time) || time < job.time || (next !== null && time >= next)) return false
    const bytes = tree.version()
    return bytes.length === job.version.length && bytes.every((v, i) => job.version[i] === v)
  }
  function discard() {
    if (!pending) return
    const { selection } = pending
    pending = undefined
    if (selection && selected.peek(selection).status === 'pending') selected.remove(selection)
    // Re-requesting the installed revision cancels its replacement without
    // scheduling removal of the current view.
    const current = view.revision(key)
    if (current) void view.prepare(key, current)
    else view.remove(key)
  }
  // One admission boundary owns exactly one aggregate projection. A read
  // must never evict a different selection, race or staged host proposal.
  const selected = createScope()
  async function open(selection) {
    if (!isSelection(selection)) return selected.fail(selection, Error('Expected a Stream view'))
    if (pending || view.get(key))
      return selected.fail(selection, Error('Use prepare and commit to replace an installed selection'))
    const staged = api.prepare(selection)
    const job = pending
    try {
      const ready = await staged
      if (pending !== job || (ready && api.commit())) return
      selected.fail(selection, Error('Stream selection unavailable'))
    } catch (error) {
      // Validation can fail before a job is installed. Its own reader still
      // needs the error even if another selection has since started.
      if ((job && pending !== job) || selected.peek(selection).status !== 'pending') return
      selected.fail(selection, error)
    }
    if (pending === job) discard()
  }
  function resolveKey(role) {
    if (typeof role === 'string') return role
    const current = view.get(key)
    const bound = names.get(role)
    if (!current || !current.modules.size) return bound
    let matched
    for (const [id, mod] of current.modules) {
      if (mod.type !== role) continue
      if (matched !== undefined) throw Error('Ambiguous system placement for ' + mod.def.id)
      matched = id
    }
    return matched ?? bound
  }
  const api = {
    request(selection) {
      const cold = selected.peek(selection).status === 'idle'
      const promise = selected.request(selection)
      if (cold) void open(selection)
      return promise
    },
    peek: selected.peek,
    async prepare(roots) {
      const time = now()
      const version = tree.version()
      const selection = isSelection(roots) ? roots : undefined
      const query = selection && selectionPlan(selection, names)
      const requested = query?.roots ?? roots
      const demand =
        requested === undefined
          ? undefined
          : new Set([...mandatory, ...(typeof requested === 'string' ? [requested] : requested)])
      const required = query && [...query.required, ...mandatory]
      const scope = scopedRows(tree.rows(), demand, required, onFailure)
      const projection = projectTree(scope, { now: time, capabilities, processors })
      const rows = demanded(projection.active, demand)
      const job = { ticket: String(++seq), version, time, projection, rows, selection, query }
      const prior = pending?.selection
      if (prior && prior !== selection && selected.peek(prior).status === 'pending') selected.remove(prior)
      // A host-staged request and a reader join the very same lifetime.
      // Only commit may resolve it, even if all the assets are cached.
      if (selection) {
        if (selected.peek(selection).status === 'failed') selected.remove(selection)
        void selected.request(selection)
      }
      pending = job
      try {
        const ready = await view.prepare(key, job.ticket)
        if (!ready || !fresh(job)) return false
        job.ready = true
        return true
      } catch (error) {
        if (pending === job && selection) selected.fail(selection, error)
        throw error
      } finally {
        if (pending === job && !job.ready) discard()
      }
    },
    staged: () => (pending?.ready && fresh(pending) ? pending.plan : undefined),
    preview(value, tick, output) {
      if (!pending?.ready || !fresh(pending)) throw Error('No staged Stream program')
      return pending.program.step(value, tick, output)
    },
    discard,
    commit() {
      const job = pending
      if (!job?.ready || !fresh(job)) return false
      // No field mask or deferred display read weakens a mandatory dependency.
      if (mandatory.size || job.query) {
        const present = new Set(job.plan.active.map((node) => node.id))
        for (const id of mandatory) if (!present.has(id)) return false
        if (job.query) for (const id of job.query.required) if (!present.has(id)) return false
      }
      if (canActivate && (canActivate(job.plan, plan()) !== true || !fresh(job))) return false
      const reuse =
        job.selection &&
        selected.peek(job.selection).status === 'ready' &&
        plan().revision === job.plan.revision
      if (job.modules.size) {
        try {
          const resolved = types.resolve(
            Array.from(job.modules.values(), (mod) => mod.def),
            traits,
          )
          for (const mod of job.modules.values()) mod.type = resolved[mod.def.id]
        } catch (error) {
          reportFailure(onFailure, error, { stage: 'plan', code: 'invalid' })
          if (job.selection) selected.fail(job.selection, error)
          discard()
          throw error
        }
      }
      if (!view.commit().length) return false
      pending = undefined
      if (!reuse) selected.publishAll(job.query ? [[job.selection, job.query.snapshot(api.get)]] : [])
      return true
    },
    get: (id) => view.get(key)?.values.get(resolveKey(id)),
    component(type) {
      const id = resolveKey(type)
      return view.get(key)?.modules.get(id)?.type
    },
    placements() {
      const state = view.get(key)
      if (!state) return []
      return state.plan.active.flatMap(({ id, revision }) => {
        const mod = state.modules.get(id)
        return mod ? [{ key: id, revision, traits: [mod.type(state.values.get(id))] }] : []
      })
    },
    run(type, frame) {
      const id = resolveKey(type)
      const run = view.get(key)?.modules.get(id)?.run
      if (!run) throw Error('System is not active')
      return run(immutable(frame))
    },
    prepared: (feature, id) => view.get(key)?.leases.get(feature)?.prepared?.get(id),
    retainPrepared: (feature, id) => view.get(key)?.leases.get(feature)?.retain?.(id),
    step: (value, tick, output) => (view.get(key)?.program ?? idle).step(value, tick, output),
    stepBatch: (tick, count, output) => (view.get(key)?.program ?? idle).stepBatch(tick, count, output),
    active: () => plan().active.map((node) => node.id),
    plan,
    stats: resources.stats,
    dispose() {
      pending = undefined
      selected.dispose()
      return kernel.dispose().finally(workers.dispose)
    },
  }
  return api
}
