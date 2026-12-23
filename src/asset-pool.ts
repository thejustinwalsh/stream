import { rememberBitmaps, retire } from './asset-bitmaps.js'

type Job = {
  id: number
  type: string
  bytes: Uint8Array
  signal: AbortSignal
  abort(): void
  resolve(value: unknown): void
  reject(error: unknown): void
  worker?: Worker
  timer?: ReturnType<typeof setTimeout>
}

type Options = {
  size?: number
  maxQueued?: number
  timeoutMs?: number
  createWorker?: () => Worker
}

export type AssetPool = ReturnType<typeof createAssetPool>

/** FIFO dispatch. Borrow immutable input until settlement, copying only when a worker is free. */
export function createAssetPool({
  size = 2,
  maxQueued = 32,
  timeoutMs = 30_000,
  createWorker = () => new Worker(new URL('./asset-worker.js', import.meta.url), { type: 'module' }),
}: Options = {}) {
  if (!Number.isSafeInteger(size) || size < 1) throw RangeError('Invalid asset pool size')
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) throw RangeError('Invalid asset queue limit')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw RangeError('Invalid asset timeout')

  const queue = new Set<Job>()
  const workers = new Set<Worker>()
  const running = new Map<Worker, Job>()
  let disposed = false
  // The host factory can call prepare() before returning its worker. Count
  // that dispatch and let the outer pump service any reentrant submissions.
  let starting = false
  const occupied = () => running.size + queue.size + Number(starting)
  let nextId = 0
  let blocked: Promise<void> | undefined
  let notify: (() => void) | undefined

  // Stages pull their next descriptor only when a worker is available. All
  // groups borrowing this pool share one availability notification. It isn't
  // a reservation, so check again after waking before calling prepare().
  function whenFull() {
    if (disposed || occupied() < size) return
    return (blocked ??= new Promise<void>((resolve) => {
      notify = resolve
    }))
  }

  function wake() {
    notify?.()
    blocked = notify = undefined
  }

  function release(job: Job) {
    job.signal.removeEventListener('abort', job.abort)
    clearTimeout(job.timer)
    if (job.worker) {
      running.delete(job.worker)
      wake()
    } else queue.delete(job)
  }

  function fail(job: Job, error: unknown) {
    release(job)
    job.reject(error)
  }

  function stop(worker: Worker, error: unknown) {
    if (!workers.delete(worker)) return
    worker.terminate()
    const job = running.get(worker)
    if (job) fail(job, error)
  }

  function acquire() {
    for (const worker of workers) if (!running.has(worker)) return worker
    const worker = createWorker()
    workers.add(worker)
    worker.onmessage = ({ data }) => {
      const job = running.get(worker)
      rememberBitmaps(data?.value, data?.bitmaps)
      if (!job || job.id !== data?.id) {
        retire(data?.value)
        return
      }
      release(job)
      if (data.ok === true) job.resolve(data.value)
      else job.reject(Error(data.error || 'Asset preparation failed'))
      pump()
    }
    worker.onerror = (event) => {
      event.preventDefault()
      stop(worker, Error(event.message || 'Asset worker crashed'))
      pump()
    }
    worker.onmessageerror = () => {
      stop(worker, Error('Unreadable asset worker response'))
      pump()
    }
    return worker
  }

  function pump() {
    if (starting) return
    for (const job of queue) {
      if (disposed || running.size >= size) break
      queue.delete(job)
      try {
        job.signal.throwIfAborted()
        starting = true
        const worker = acquire()
        starting = false
        // The host factory may synchronously cancel the borrow or tear down its stage.
        if (disposed) {
          stop(worker, undefined)
          throw Error('Asset pool disposed')
        }
        job.signal.throwIfAborted()
        job.worker = worker
        running.set(worker, job)
        job.timer = setTimeout(() => {
          if (running.get(worker) !== job) return
          stop(worker, new DOMException('Asset preparation timed out', 'TimeoutError'))
          pump()
        }, timeoutMs)
        // A cache lease can be a subarray, or a Node Buffer whose slice still aliases the cache.
        const buffer = new Uint8Array(job.bytes).buffer
        worker.postMessage({ id: job.id, type: job.type, buffer }, [buffer])
      } catch (error) {
        starting = false
        if (job.worker) stop(job.worker, error)
        else {
          fail(job, error)
          wake()
        }
      }
    }
  }

  function prepare(type: string, bytes: Uint8Array, signal: AbortSignal) {
    return new Promise<unknown>((resolve, reject) => {
      if (disposed) throw Error('Asset pool disposed')
      signal.throwIfAborted()
      if (occupied() >= size + maxQueued) throw RangeError('Asset queue full')
      function abort() {
        if (job.worker) stop(job.worker, signal.reason)
        else if (queue.delete(job)) reject(signal.reason)
        pump()
      }
      const job: Job = { id: ++nextId, type, bytes, signal, abort, resolve, reject }
      signal.addEventListener('abort', abort, { once: true })
      queue.add(job)
      pump()
    })
  }

  function dispose() {
    disposed = true
    wake()
    const error = Error('Asset pool disposed')
    for (const job of queue) fail(job, error)
    for (const worker of workers) stop(worker, error)
  }

  return {
    prepare,
    dispose,
    parallelism: size,
    whenFull,
    stats: () => ({ workers: workers.size, running: running.size, queued: queue.size }),
  }
}
