import { digest } from './plan.mjs'
import { bytesToHex } from '@noble/hashes/utils.js'
import { DeliveryError, reportFailure } from '../dist/failures.js'

// Keep multi-megabyte verification out of the synchronous plan compiler.
async function fingerprint(bytes) {
  if (bytes.byteLength < 65536) return digest(bytes)
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

// One reservation per digest, including queued and in-flight reads. Consumers
// borrow the verified bytes read-only until they release their own lease.
export function objects({ maxBytes, concurrency = 2, onFailure, copy = false }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw Error('Invalid object byte budget')
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw Error('Invalid object concurrency')
  const cache = new Map()
  const queue = new Set()
  let reserved = 0
  let running = 0

  async function load(slot) {
    const signal = slot.controller.signal
    let stage = 'fetch'
    try {
      // A synchronous failure must not recurse through the rest of the queue.
      await Promise.resolve()
      signal.throwIfAborted()
      const source = await slot.read(slot.hash, { signal, size: slot.size })
      signal.throwIfAborted()
      stage = 'verify'
      if (!(source instanceof Uint8Array) || source.byteLength !== slot.size)
        throw new DeliveryError('Object verification failed for ' + slot.hash, 'integrity')
      // A reader may recycle its backing buffer after returning it. Verify
      // the exact private copy used by all later leases, including on retry.
      const bytes = copy ? new Uint8Array(source) : source
      if ((await fingerprint(bytes)) !== slot.hash)
        throw new DeliveryError('Object verification failed for ' + slot.hash, 'integrity')
      signal.throwIfAborted()
      slot.bytes = bytes
      slot.ready.resolve()
    } catch (error) {
      // A shared fetch can reject several leases. Count the actual operation once.
      reportFailure(
        onFailure,
        error,
        {
          ...slot.context,
          stage,
          code: stage === 'fetch' ? 'network' : 'exception',
          asset: slot.hash,
        },
        signal,
      )
      slot.ready.reject(error)
    } finally {
      slot.read = undefined
      slot.context = undefined
      running--
      pump()
    }
  }

  function pump() {
    for (const slot of queue) {
      if (running >= concurrency) break
      queue.delete(slot)
      running++
      void load(slot)
    }
  }

  function reserve(assets, read, context) {
    const required = new Map()
    let remaining = maxBytes - reserved
    // Check the complete request before changing refcounts or starting I/O.
    for (const { hash, size } of assets) {
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(size) || size < 0)
        throw Error('Invalid object descriptor')
      const existing = required.get(hash) ?? cache.get(hash)?.size
      if (existing !== undefined && existing !== size) throw Error('Inconsistent size for ' + hash)
      if (existing === undefined) remaining -= size
      if (remaining < 0) throw new DeliveryError('Object byte budget exceeded', 'budget')
      required.set(hash, size)
    }
    const slots = []
    for (const [hash, size] of required) {
      let slot = cache.get(hash)
      if (!slot) {
        slot = {
          hash,
          size,
          read,
          context,
          refs: 0,
          controller: new AbortController(),
          ready: Promise.withResolvers(),
        }
        reserved += size
        cache.set(hash, slot)
        queue.add(slot)
      }
      slot.refs++
      slots.push(slot)
    }
    return slots
  }

  async function acquire(assets, read, signal, context) {
    signal?.throwIfAborted()
    let slots
    try {
      slots = reserve(assets, read, context)
    } catch (error) {
      reportFailure(onFailure, error, { ...context, stage: 'fetch', code: 'invalid' }, signal)
      throw error
    }
    const blobs = new Map()
    function release() {
      blobs.clear()
      for (const slot of slots.splice(0)) {
        if (--slot.refs) continue
        cache.delete(slot.hash)
        reserved -= slot.size
        slot.bytes = undefined
        if (queue.delete(slot)) slot.ready.reject(new Error('Object request withdrawn'))
        else if (slot.read) slot.controller.abort()
      }
    }
    const cancelled = Promise.withResolvers()
    function abort() {
      cancelled.reject(signal.reason)
      release()
    }
    try {
      signal?.addEventListener('abort', abort, { once: true })
      const ready = Promise.all(slots.map((slot) => slot.ready.promise))
      pump()
      await (signal ? Promise.race([ready, cancelled.promise]) : ready)
      signal?.throwIfAborted()
      for (const { hash, bytes } of slots) blobs.set(hash, bytes)
      return { blobs, release }
    } catch (error) {
      release()
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }
  return { acquire, stats: () => ({ bytes: reserved, objects: cache.size, running, queued: queue.size }) }
}
