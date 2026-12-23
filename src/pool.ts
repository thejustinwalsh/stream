export type Source<T> = {
  /** A revision identifies the complete, immutable, shareable resource. */
  prepare(revision: string, signal: AbortSignal): T | Promise<T>
  /** Resolve only after the final external reader, including GPU work, has left. */
  dispose?(value: T): void | Promise<void>
}

export type Entry<T> = {
  revision: string
  owners: number
  controller: AbortController
  value?: T
  waiters: Set<(outcome: Outcome) => void>
}

type Outcome = { ok: true } | { ok: false; error: unknown }

export function pool<T>(source: Source<T>) {
  const cache = new Map<string, Entry<T>>()
  const jobs = new Set<Promise<void>>()
  const failures: unknown[] = []
  function run(work: () => Promise<void>) {
    // Defer all user callbacks past the synchronous ownership handoff.
    const job = Promise.resolve()
      .then(work)
      .catch((error) => {
        failures.push(error)
      })
    jobs.add(job)
    void job.then(() => jobs.delete(job))
  }
  function retire(value: T) {
    if (source.dispose)
      run(async () => {
        await source.dispose!(value)
      })
  }
  async function load(entry: Entry<T>) {
    if (!entry.owners) return
    let outcome: Outcome
    try {
      const value = await source.prepare(entry.revision, entry.controller.signal)
      if (value === undefined) throw TypeError('A stream handle cannot be undefined')
      if (!entry.owners) return retire(value)
      entry.value = value
      outcome = { ok: true }
    } catch (error) {
      if (cache.get(entry.revision) === entry) cache.delete(entry.revision)
      outcome = { ok: false, error }
    }
    for (const notify of entry.waiters) notify(outcome)
    entry.waiters.clear()
  }
  function acquire(revision: string) {
    const existing = cache.get(revision)
    if (existing) {
      existing.owners++
      return existing
    }
    const entry: Entry<T> = { revision, owners: 1, controller: new AbortController(), waiters: new Set() }
    cache.set(revision, entry)
    run(() => load(entry))
    return entry
  }
  function release(entry: Entry<T>) {
    if (--entry.owners) return
    if (cache.get(entry.revision) === entry) cache.delete(entry.revision)
    if (entry.value !== undefined) retire(entry.value)
    else entry.controller.abort()
  }
  async function drain() {
    // An aborted loader may still resolve with a handle requiring its own fence.
    while (jobs.size) await Promise.all(jobs)
    if (failures.length) throw new AggregateError(failures, 'Stream cleanup failed')
  }
  return { acquire, release, drain }
}
