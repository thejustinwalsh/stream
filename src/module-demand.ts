import { reportFailure, type FailureReporter } from './failures.js'

// Concurrent consumers share one activation. The host module map owns each
// successful import for this document. Never keep a second cache of namespaces.
export function createModuleDemand(
  options: {
    onFailure?: FailureReporter
    observe?: (feature: string, state: 'loading' | 'ready' | 'failed') => void
  } = {},
) {
  const pending = new Map<string, Promise<unknown>>()
  function signal(feature: string, state: 'loading' | 'ready' | 'failed') {
    try {
      void Promise.resolve(options.observe?.(feature, state)).catch(() => {})
    } catch {
      /* diagnostics cannot control activation */
    }
  }
  return function demand<T>(feature: string, load: () => Promise<T>): Promise<T> {
    const current = pending.get(feature)
    if (current) return current as Promise<T>
    const job = Promise.resolve()
      .then(load)
      .then(
        (value) => {
          signal(feature, 'ready')
          return value
        },
        (error) => {
          signal(feature, 'failed')
          reportFailure(options.onFailure, error, { stage: 'activate', feature, code: 'exception' })
          throw error
        },
      )
      .finally(() => pending.delete(feature))
    pending.set(feature, job)
    signal(feature, 'loading')
    return job
  }
}
