import { errorObserver } from './failures.js'

/** A live handle remains valid for one ownership lifetime. Values must be stable
 * immutable snapshots. A successful request never has to suspend on replacement. */
export type Live<T> = {
  readonly read: () => T
  readonly subscribe: (notify: () => void) => () => void
}

export type LiveState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'pending' }
  | { readonly status: 'closed' }
  | { readonly status: 'ready'; readonly live: Live<T> }
  | { readonly status: 'failed'; readonly error: unknown }

export interface Scope<K, T> {
  request(key: K): Promise<Live<T>>
  peek(key: K): LiveState<T>
  publish(key: K, value: T): void
  publishAll(entries: Iterable<readonly [K, T]>): void
  fail(key: K, error: unknown): void
  remove(key: K): void
  dispose(): void
}

type Listener = () => void
type Waiter<T> = {
  promise: Promise<Live<T>>
  resolve: (live: Live<T>) => void
  reject: (error: unknown) => void
}
type Entry<T> = {
  state: LiveState<T>
  value?: T
  waiter?: Waiter<T>
  listeners?: Set<Listener>
  controller?: AbortController
}
type Options<K, T> = {
  /** Omit for a host that calls publish after a frame or admission barrier. */
  start?: (key: K, signal: AbortSignal) => T | Promise<T>
  onError?: (error: unknown) => void
  signal?: AbortSignal
}
const idle = Object.freeze({ status: 'idle' } as const)
const pending = Object.freeze({ status: 'pending' } as const)
const closed = Object.freeze({ status: 'closed' } as const)
const cancelled = () => new DOMException('Stream ownership ended', 'AbortError')

function waiter<T>(): Waiter<T> {
  let resolve!: Waiter<T>['resolve'], reject!: Waiter<T>['reject']
  const promise = new Promise<Live<T>>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  // Prefetch and abandoned intents may never install a rejection handler.
  void promise.catch(() => {})
  return { promise, resolve, reject }
}
function handle<T>(entry: Entry<T>): Live<T> {
  function check() {
    if (entry.state.status !== 'ready') throw cancelled()
  }
  return Object.freeze({
    read() {
      check()
      return entry.value as T
    },
    subscribe(fn: Listener) {
      check()
      const listeners = (entry.listeners ??= new Set<Listener>())
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  })
}

/** Single owner for a set of independent keys. One promise per key and
 * lifetime. Only publish committed values. No promise allocations on peek. */
export function createScope<K, T>({ start, signal, onError }: Options<K, T> = {}): Scope<K, T> {
  const report = errorObserver(onError)
  const entries = new Map<K, Entry<T>>()
  let disposed = false
  let afterClose: Waiter<T> | undefined
  function slot(key: K) {
    if (disposed) throw cancelled()
    let entry = entries.get(key)
    if (!entry) entries.set(key, (entry = { state: pending }))
    return entry
  }
  function announce(entry: Entry<T>) {
    const controller = entry.controller
    entry.controller = undefined
    controller?.abort()
    const listeners = entry.listeners
    if (!listeners?.size) return
    // Subscribe/unsubscribe during notification affects the next publication.
    const current = Array.from(listeners)
    for (const fn of current) {
      if (!listeners.has(fn)) continue
      try {
        fn()
      } catch (error) {
        report(error)
      }
    }
    if (entry.state === closed) listeners.clear()
  }
  function install(entry: Entry<T>, value: T) {
    if (entry.state.status === 'ready' && Object.is(entry.value, value)) return false
    entry.value = value
    if (entry.state.status !== 'ready') {
      // A failed attempt's promise stays rejected. Explicit recovery starts a new lifetime.
      if (entry.state.status === 'failed') entry.waiter = undefined
      const live = handle(entry)
      entry.state = Object.freeze({ status: 'ready', live })
      entry.waiter?.resolve(live)
    }
    return true
  }
  function publish(key: K, value: T) {
    const entry = slot(key)
    if (install(entry, value)) announce(entry)
  }
  function fail(key: K, error: unknown) {
    const entry = slot(key)
    if (entry.state.status !== 'pending') return
    entry.state = Object.freeze({ status: 'failed', error })
    entry.waiter?.reject(error)
    announce(entry)
  }
  async function load(key: K, entry: Entry<T>, controller: AbortController) {
    try {
      const value = await start!(key, controller.signal)
      if (entry.controller !== controller || entry.state !== pending) return
      entry.controller = undefined
      publish(key, value)
    } catch (error) {
      if (entry.controller !== controller || entry.state !== pending) return
      entry.controller = undefined
      fail(key, error)
    }
  }
  function request(key: K) {
    if (disposed) {
      if (!afterClose) {
        afterClose = waiter<T>()
        afterClose.reject(cancelled())
      }
      return afterClose.promise
    }
    const entry = slot(key)
    if (entry.waiter) return entry.waiter.promise
    const job = (entry.waiter = waiter<T>())
    if (entry.state.status === 'ready') job.resolve(entry.state.live)
    else if (entry.state.status === 'failed') job.reject(entry.state.error)
    else if (start) void load(key, entry, (entry.controller = new AbortController()))
    return job.promise
  }
  function end(key: K, entry: Entry<T>) {
    entries.delete(key)
    entry.state = closed
    entry.value = undefined
    entry.waiter?.reject(cancelled())
    entry.waiter = undefined
  }
  function remove(key: K) {
    const entry = entries.get(key)
    if (entry) {
      end(key, entry)
      announce(entry)
    }
  }
  function publishAll(input: Iterable<readonly [K, T]>) {
    const next = new Map<K, T>()
    for (const [key, value] of input) {
      if (next.has(key)) throw Error('Duplicate Stream key')
      next.set(key, value)
    }
    if (disposed) throw cancelled()
    const changed: Entry<T>[] = []
    for (const [key, entry] of entries)
      if (!next.has(key)) {
        end(key, entry)
        changed.push(entry)
      }
    for (const [key, value] of next) {
      const entry = slot(key)
      if (install(entry, value)) changed.push(entry)
    }
    // No abort listener or subscriber sees a partially replaced selection.
    for (const entry of changed) announce(entry)
  }
  function dispose() {
    if (disposed) return
    signal?.removeEventListener('abort', dispose)
    disposed = true
    const retiring = Array.from(entries.values())
    for (const [key, entry] of entries) end(key, entry)
    for (const entry of retiring) announce(entry)
  }
  if (signal?.aborted) dispose()
  else signal?.addEventListener('abort', dispose, { once: true })
  return {
    request,
    peek: (key) => (disposed ? closed : (entries.get(key)?.state ?? idle)),
    publish,
    publishAll,
    fail,
    remove,
    dispose,
  }
}
