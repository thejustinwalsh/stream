/** Bounded diagnostics only. Raw exceptions stay with the caller and onError. */
export type StreamFailure = Readonly<{
  stage: 'head' | 'plan' | 'fetch' | 'verify' | 'decode' | 'activate' | 'retire' | 'runtime'
  code: 'network' | 'http' | 'invalid' | 'integrity' | 'budget' | 'exception' | 'timeout'
  revision?: string
  feature?: string
  asset?: string
  status?: number
  optional?: boolean
}>

export type FailureReporter = (failure: StreamFailure) => void

// Internal transport metadata. Never infer a reason by searching an error message.
export class DeliveryError extends Error {
  constructor(
    message: string,
    readonly reason: 'http' | 'integrity' | 'budget',
    readonly status?: number,
  ) {
    super(message)
  }
}

const hash = (value?: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export function reportFailure(
  report: FailureReporter | undefined,
  error: unknown,
  context: StreamFailure,
  signal?: AbortSignal,
) {
  if (!report) return
  try {
    const name = (error as Error | null)?.name
    const timeout = signal?.aborted ? signal.reason?.name === 'TimeoutError' : name === 'TimeoutError'
    if (!timeout && (signal?.aborted || name === 'AbortError')) return
    const { feature, revision, asset, optional } = context
    const delivery = error instanceof DeliveryError ? error : undefined
    const status =
      delivery?.status ??
      (context.stage === 'fetch' || context.stage === 'head'
        ? (error as { status?: number } | null)?.status
        : undefined)
    const http = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    const reason = delivery?.reason
    let code = context.code
    if (http) code = 'http'
    if (reason === 'http' || reason === 'integrity' || reason === 'budget') code = reason
    if (timeout) code = 'timeout'
    const event: StreamFailure = Object.freeze({
      stage: context.stage === 'fetch' && code === 'integrity' ? 'verify' : context.stage,
      code,
      ...(hash(revision) && { revision }),
      ...(hash(asset) && { asset }),
      ...(typeof feature === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(feature) && { feature }),
      ...(typeof optional === 'boolean' && { optional }),
      ...(http && { status }),
    })
    // Neither synchronous throws nor rejected promises can replace the original failure.
    void Promise.resolve(report(event)).catch(() => {})
  } catch {
    // Diagnostic callbacks are best effort, including for hostile thrown values.
  }
}

// Fire-and-forget observers must never turn an already handled failure into
// an unhandled rejection. Consumers still receive the original load error.
export function errorObserver(callback: (error: unknown, key?: string) => void = console.error) {
  return (error: unknown, key?: string) => {
    try {
      void Promise.resolve(callback(error, key)).catch(() => {})
    } catch {
      // A synchronous reporter can fail too.
    }
  }
}
