import { retire } from './asset-bitmaps.js'
import { createAssetPool, type AssetPool } from './asset-pool.js'

type File = { hash: string; type?: string }
type Slot = {
  refs: number
  abort: AbortController
  ready: Promise<void>
  value?: unknown
}
export type Prepared = {
  get(file: File): unknown
  retain(file: File): { value: unknown; release(): void } | undefined
  release(): void
}
type Executor = Pick<AssetPool, 'prepare'> & Partial<Pick<AssetPool, 'parallelism' | 'whenFull'>>
const key = (a: File) => a.type + '/' + a.hash

// Hold a decoded object exactly while staged or active revisions need it.
// Distinct processors can consume identical bytes without sharing their output.
export function assetStage(external?: Executor) {
  let owned: AssetPool | undefined
  const live = new Map<string, Slot>()
  function retain(pool: Executor, id: string, type: string, bytes: Uint8Array) {
    const current = live.get(id)
    if (current) {
      current.refs++
      return current
    }
    const abort = new AbortController()
    // Publish the pending result before invoking the host. A worker factory
    // can synchronously request this same decode on behalf of another owner.
    let start!: () => void
    const prepared = new Promise<unknown>((resolve, reject) => {
      start = () => {
        try {
          resolve(pool.prepare(type, bytes, abort.signal))
        } catch (error) {
          reject(error)
        }
      }
    })
    const slot: Slot = {
      refs: 1,
      abort,
      ready: prepared.then((value) => {
        if (!slot.refs) {
          retire(value)
          return
        }
        if (value === undefined) throw Error('Empty prepared asset')
        slot.value = value
      }),
    }
    live.set(id, slot)
    start()
    return slot
  }
  function drop(id: string, slot: Slot) {
    if (--slot.refs > 0) return
    live.delete(id)
    slot.abort.abort()
    retire(slot.value)
    slot.value = undefined
  }

  async function acquire(
    files: readonly File[],
    bytes: ReadonlyMap<string, Uint8Array>,
    signal: AbortSignal,
  ): Promise<Prepared> {
    signal.throwIfAborted()
    const pool = external ?? (owned ??= createAssetPool())
    let held: Map<string, Slot> | undefined = new Map()
    function release() {
      if (!held) return
      // Detach before aborting any decoder. Its cleanup can call back into
      // this group while other groups still need the same slots.
      const previous = held
      held = undefined
      for (const [id, slot] of previous) drop(id, slot)
    }
    function pin(file: File) {
      const id = key(file)
      const slot = held?.get(id)
      if (!slot) return
      slot.refs++
      let active = true
      return {
        value: slot.value,
        release() {
          if (!active) return
          active = false
          drop(id, slot)
        },
      }
    }
    // Keep a cursor per group. No job, copy or per-file promise exists for
    // descriptors past the cursor. Shared pools also pace independent stages.
    let cursor = 0
    async function consume() {
      while (held && cursor < files.length) {
        const file = files[cursor]
        if (!file.type || file.type === 'bytes') {
          cursor++
          continue
        }
        const id = key(file)
        if (held.has(id)) {
          cursor++
          continue
        }
        const blocked = !live.has(id) && pool.whenFull?.()
        if (blocked) {
          await blocked
          continue
        }
        cursor++
        const source = bytes.get(file.hash)
        if (!source) throw Error('Missing verified input')
        const slot = retain(pool, id, file.type, source)
        // A host-provided worker factory may synchronously abort the group.
        if (held) held.set(id, slot)
        else drop(id, slot)
        await slot.ready
      }
    }
    let cancel!: (error: unknown) => void
    const cancelled = new Promise<never>((_, reject) => {
      cancel = reject
    })
    const abort = () => {
      release()
      cancel(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const count = Math.min(files.length, pool.parallelism ?? 1)
      const ready = Promise.all(Array.from({ length: count }, consume))
      await Promise.race([ready, cancelled])
      signal.throwIfAborted()
      return { get: (file) => held?.get(key(file))?.value, retain: pin, release }
    } catch (error) {
      release()
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  return {
    acquire,
    dispose() {
      owned?.dispose()
    },
  }
}
