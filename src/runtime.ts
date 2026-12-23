import { kernel, Request, Ready, Fail, Reset, Remove, type Row, type Kernel } from './kernel.js'
import { pool, type Entry, type Source } from './pool.js'
export type { Source } from './pool.js'

export type Change = Readonly<{ key: string; from: string | null; to: string | null }>
export type ViewOptions<T> = {
  signal?: AbortSignal
  /** Synchronous, pure veto for replacement or voluntary removal. */
  canSwap?(change: Change, current: T, next: T | undefined): boolean
}
export interface View<T> {
  /** True means staged or already current. False means abandoned before readiness. */
  prepare(key: string, revision: string): Promise<boolean>
  remove(key: string): void
  commit(): readonly Change[]
  revision(key: string): string | undefined
  get(key: string): T | undefined
  each(visit: (value: T, key: string) => void): void
  dispose(): void
}
export interface Stream<T> {
  view(options?: ViewOptions<T>): View<T>
  dispose(): Promise<void>
}
type Intent<T> = {
  entry: Entry<T>
  ready: Promise<boolean>
  cancel: () => void
}
type Slot<T> = Row & {
  key: string
  current?: Entry<T>
  next?: Intent<T>
  change?: Change
}

const idle: readonly Change[] = Object.freeze([])
function checkID(id: string) {
  if (typeof id !== 'string' || !id.length) throw TypeError('Expected a nonempty stream key or revision')
}

export async function stream<T>(source: Source<T>): Promise<Stream<T>> {
  if (typeof source.prepare !== 'function') throw TypeError('Expected prepare')
  const engine = await kernel()
  const resources = pool(source)
  const views = new Set<() => void>()
  let closing: Promise<void> | undefined
  return {
    view(options = {}) {
      if (closing) throw Error('Stream closed')
      options.signal?.throwIfAborted()
      const v = createView(engine, resources, options, views)
      views.add(v.dispose)
      return v
    },
    dispose() {
      if (!closing) {
        // Set the gate before cancellation can notify host listeners.
        closing = Promise.resolve().then(() => resources.drain())
        for (const close of views) close()
      }
      return closing
    },
  }
}

function createView<T>(
  engine: Kernel,
  resources: ReturnType<typeof pool<T>>,
  options: ViewOptions<T>,
  views: Set<() => void>,
): View<T> {
  const slots = new Map<string, Slot<T>>()
  const dirty = new Set<Slot<T>>()
  const rows: Slot<T>[] = []
  const { signal, canSwap } = options
  let serial = 0
  let closed = false,
    reading = false
  function writable() {
    if (closed || signal?.aborted) throw Error('View closed')
    if (reading) throw Error('Cannot mutate a stream view inside a reader')
  }
  function stage(slot: Slot<T>) {
    slot.change = Object.freeze({
      key: slot.key,
      from: slot.current?.revision ?? null,
      to: slot.next?.entry.revision ?? null,
    })
    dirty.add(slot)
  }
  function forget(slot: Slot<T>) {
    dirty.delete(slot)
    slot.change = undefined
    const previous = slot.next
    slot.next = undefined
    previous?.cancel()
    return previous?.entry
  }
  function prepare(key: string, revision: string) {
    writable()
    checkID(key)
    checkID(revision)
    let slot = slots.get(key)
    if (slot?.next?.entry.revision === revision) return slot.next.ready
    if (slot?.current?.revision === revision) {
      const old = forget(slot)
      engine.event(slot, Reset)
      if (old) resources.release(old)
      return Promise.resolve(true)
    }
    if (serial === 0xffffffff) throw RangeError('Stream ticket space exhausted')
    if (!slot) {
      slot = { key, active: 0, pending: 0, phase: 0, allowed: false, result: 0 }
      slots.set(key, slot)
    }
    const old = forget(slot)
    const entry = resources.acquire(revision)
    const ticket = ++serial
    engine.event(slot, Request, ticket)
    const intent = watch(slot, entry, ticket)
    slot.next = intent
    if (entry.value !== undefined) {
      engine.event(slot, Ready, ticket)
      stage(slot)
    }
    if (old) resources.release(old)
    return intent.ready
  }
  function watch(slot: Slot<T>, entry: Entry<T>, ticket: number): Intent<T> {
    if (entry.value !== undefined) return { entry, ready: Promise.resolve(true), cancel() {} }
    let cancel!: () => void
    const ready = new Promise<boolean>((resolve, reject) => {
      const finish: Parameters<typeof entry.waiters.add>[0] = (outcome) => {
        if (slot.next?.entry !== entry || slot.pending !== ticket) return
        engine.event(slot, outcome.ok ? Ready : Fail, ticket)
        if (outcome.ok) {
          stage(slot)
          resolve(true)
        } else {
          slot.next = undefined
          if (!slot.current) slots.delete(slot.key)
          reject(outcome.error)
          resources.release(entry)
        }
      }
      cancel = () => {
        entry.waiters.delete(finish)
        resolve(false)
      }
      entry.waiters.add(finish)
    })
    return { entry, ready, cancel }
  }
  function remove(key: string) {
    writable()
    const slot = slots.get(key)
    if (!slot) return
    const old = forget(slot)
    engine.event(slot, Remove)
    if (slot.current) stage(slot)
    else slots.delete(key)
    if (old) resources.release(old)
  }
  function commit() {
    writable()
    if (!dirty.size) return idle
    reading = true
    try {
      // Finish every host decision before publishing anything.
      for (const slot of dirty) {
        slot.allowed =
          !slot.current ||
          !canSwap ||
          canSwap(slot.change!, slot.current.value!, slot.next?.entry.value) === true
        if (closed || signal?.aborted) return idle
        rows.push(slot)
      }
      engine.commit(rows)
      let changes: Change[] | undefined
      for (const slot of rows) {
        if (slot.result !== 2 && slot.result !== 3) continue
        changes ??= []
        changes.push(slot.change!)
        dirty.delete(slot)
        slot.change = undefined
        const old = slot.current
        slot.current = slot.next?.entry
        slot.next = undefined
        if (!slot.current) slots.delete(slot.key)
        if (old) resources.release(old)
      }
      return changes ?? idle
    } finally {
      rows.length = 0
      reading = false
    }
  }
  function dispose() {
    if (closed) return
    closed = true
    views.delete(dispose)
    signal?.removeEventListener('abort', dispose)
    for (const slot of slots.values()) {
      const entry = forget(slot)
      if (entry) resources.release(entry)
      if (slot.current) resources.release(slot.current)
    }
    slots.clear()
  }
  signal?.addEventListener('abort', dispose, { once: true })
  return {
    prepare,
    remove,
    commit,
    dispose,
    revision: (key) => slots.get(key)?.current?.revision,
    get: (key) => slots.get(key)?.current?.value,
    each(visit) {
      writable()
      reading = true
      try {
        for (const [key, slot] of slots) if (slot.current) visit(slot.current.value!, key)
      } finally {
        reading = false
      }
    },
  }
}
