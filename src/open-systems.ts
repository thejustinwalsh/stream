import { connectTree } from '../spike/connection.mjs'
import { openTreeFeed } from '../spike/distribution.mjs'
import { integerSteps } from '../spike/steps.mjs'
import { fetchBytes } from '../spike/http.mjs'

type Options = Pick<
  Parameters<typeof connectTree>[1],
  'assetPool' | 'processors' | 'maxBytes' | 'concurrency' | 'now' | 'onFailure' | 'stepBuffer' | 'stepBuffers'
>

/** Same-origin client for checked i32 systems. No executable JS imports. */
export async function openSystems(directory: string | URL, options: Options = {}) {
  const base = new URL(directory, globalThis.location?.href)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  function read(hash: string, { signal, size }: { signal: AbortSignal; size: number }) {
    return fetchBytes(new URL('objects/' + hash, base), size, signal, { exact: true })
  }
  const feed = openTreeFeed({
    read(hash, opts) {
      if (opts.size > 4 * 1024 * 1024) throw Error('Oversize graph')
      return read(hash, opts)
    },
  })
  const operations = { ...integerSteps, 'bundle.v1': () => null }
  const runtime = await connectTree(feed.tree, { ...options, read, operations }).catch((error) => {
    feed.dispose()
    throw error
  })
  let pending: AbortController | undefined
  let ready: string | undefined
  let closed = false
  function discard() {
    ready = undefined
    pending?.abort()
    pending = undefined
    runtime.discard()
  }
  return {
    /** Revalidate the head at demand time. A missing root cannot silently become an empty program. */
    async prepare(roots: readonly string[]) {
      if (closed) throw Error('Closed Stream session')
      const requested = [...roots]
      discard()
      const { signal } = (pending = new AbortController())
      try {
        const bytes = await fetchBytes(new URL('head.json', base), 4096, signal, { cache: 'no-store' })
        await feed.update(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), signal)
        if (signal.aborted || !(await runtime.prepare(requested)) || signal.aborted) return
        const next = runtime.staged()
        if (!next || !requested.every((root) => next.active.some((row) => row.id === root))) return
        ready = next.revision
        return ready
      } catch (error) {
        if (!signal.aborted) throw error
        return
      } finally {
        if (!signal.aborted && ready === undefined) discard()
      }
    },
    /** In multiplayer the caller must supply the revision authorized by the room. */
    commit(expected: string) {
      if (!ready || ready !== expected || runtime.staged()?.revision !== expected || !runtime.commit())
        return false
      ready = undefined
      pending = undefined
      return true
    },
    plan: runtime.plan,
    staged: runtime.staged,
    stats: runtime.stats,
    preview: runtime.preview,
    discard,
    step: runtime.step,
    stepBatch: runtime.stepBatch,
    prepared: runtime.prepared,
    retainPrepared: runtime.retainPrepared,
    async dispose() {
      if (closed) return
      closed = true
      discard()
      try {
        await runtime.dispose()
      } finally {
        feed.dispose()
      }
    },
  }
}
