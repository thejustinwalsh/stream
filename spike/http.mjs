// Same-origin adapter for the private browser rehearsal. Pin the plan once.
// Asset bytes are verified in the loader before any host decoder runs.
import { digest } from './plan.mjs'
import { objectIndex, parseHead } from './release.mjs'
import { DeliveryError, reportFailure } from '../dist/failures.js'

export async function fetchBytes(url, limit, signal, { cache = 'default', exact = false } = {}) {
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', cache, signal })
  if (!response.ok || !response.body)
    throw new DeliveryError('Stream fetch failed ' + response.status, 'http', response.status)
  const reader = response.body.getReader()
  let size = 0
  const result = exact ? new Uint8Array(limit) : null
  const chunks = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (size + value.byteLength > limit) {
      await reader.cancel()
      throw new DeliveryError('Stream response exceeds limit', 'integrity')
    }
    if (result) result.set(value, size)
    else chunks.push(value)
    size += value.byteLength
  }
  if (result) {
    if (size !== limit) throw new DeliveryError('Truncated Stream object', 'integrity')
    return result
  }
  if (chunks.length === 1) return chunks[0]
  const metadata = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    metadata.set(chunk, offset)
    offset += chunk.byteLength
  }
  return metadata
}

export async function openRelease(directory, { signal, onFailure } = {}) {
  let stage = 'head',
    code = 'invalid',
    revision
  try {
    const root = new URL(directory, globalThis.location?.href)
    if (!root.pathname.endsWith('/')) root.pathname += '/'
    const decode = new TextDecoder('utf-8', { fatal: true })
    code = 'network'
    const bytes = await fetchBytes(new URL('head.json', root), 1024, signal, { cache: 'no-cache' })
    code = 'invalid'
    const head = parseHead(decode.decode(bytes))
    revision = head.revision
    stage = 'plan'
    code = 'network'
    const file = await fetchBytes(new URL('plans/' + head.hash + '.json', root), 4 * 1024 * 1024, signal)
    code = 'integrity'
    if (digest(file) !== head.hash) throw Error('Stream plan digest mismatch')
    code = 'invalid'
    const plan = JSON.parse(decode.decode(file))
    const sizes = objectIndex(head, plan)
    return {
      head,
      plan,
      // The loader reports each shared read once, with its owning feature.
      async read(hash, { signal } = {}) {
        if (!sizes.has(hash)) throw Error('Unknown asset in this release')
        return fetchBytes(new URL('objects/' + hash, root), sizes.get(hash), signal, { exact: true })
      },
    }
  } catch (error) {
    reportFailure(onFailure, error, { stage, code, revision }, signal)
    throw error
  }
}
