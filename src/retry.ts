export type RetryOptions = {
  signal?: AbortSignal
  /** Absolute UTC epoch milliseconds. Defaults to 15 seconds from now. */
  deadline?: number
  /** Includes the first read. Default 8, maximum 32. */
  maxAttempts?: number
  shouldRetry?(error: unknown): boolean
  /** Best-effort notification before backoff. Delivery never waits for the observer. */
  onProgress?(event: { attempt: number; delayMs: number }): void
}

/** Fetch rejects transport failures with TypeError. Ordinary application
 * errors (including an invalid head, history or digest) are terminal. */
export function isTransientDelivery(error: unknown): boolean {
  if (error && typeof error === 'object') {
    if ('name' in error && error.name === 'AbortError') return false
    if ('reason' in error && (error.reason === 'integrity' || error.reason === 'budget')) return false
    if ('status' in error && typeof error.status === 'number')
      return error.status === 408 || error.status === 429 || (error.status >= 500 && error.status < 600)
    if ('name' in error && (error.name === 'NetworkError' || error.name === 'TimeoutError')) return true
  }
  return error instanceof TypeError
}

/** Retry one transport read. Return data that needs no explicit release.
 * Cancellation or expiry can discard even a completed result. There is no
 * disposal hook. Validate and acquire owned resources after delivery. */
export async function retryDelivery<T>(
  read: (signal: AbortSignal) => T | Promise<T>,
  {
    signal,
    deadline = Date.now() + 15_000,
    maxAttempts = 8,
    shouldRetry = isTransientDelivery,
    onProgress,
  }: RetryOptions = {},
): Promise<T> {
  const remaining = deadline - Date.now()
  if (!Number.isSafeInteger(deadline) || remaining > 0x7fffffff) throw RangeError('Invalid delivery deadline')
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 32)
    throw RangeError('Invalid delivery attempt limit')
  signal?.throwIfAborted()
  const timeout = new AbortController()
  const abort = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  const expire = () => timeout.abort(new DOMException('Delivery deadline elapsed', 'TimeoutError'))
  const check = () => {
    if (Date.now() >= deadline) expire()
    abort.throwIfAborted()
  }
  check()
  const timer = setTimeout(expire, remaining)
  let delay: ReturnType<typeof setTimeout> | undefined
  let cancel: () => void
  // Also bound a reader that ignores its AbortSignal or a cancellation during backoff.
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(abort.reason)
    abort.addEventListener('abort', cancel, { once: true })
  })
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        // Attach the rejection handler to stopped before the next deadline
        // check can abort the signal, even if the clock jumps on entry.
        const value = await Promise.race([
          stopped,
          Promise.resolve().then(() => {
            check()
            return read(abort)
          }),
        ])
        check()
        return value
      } catch (error) {
        check()
        if (attempt >= maxAttempts || !shouldRetry(error)) throw error
        const cap = Math.min(2000, 100 * 2 ** (attempt - 1))
        const delayMs = Math.floor(cap * (0.5 + Math.random() * 0.5))
        try {
          if (onProgress) void Promise.resolve(onProgress({ attempt, delayMs })).catch(() => {})
        } catch {
          // A progress observer cannot replace the transport result or decide retries.
        }
        await Promise.race([
          stopped,
          new Promise<void>((resolve) => {
            delay = setTimeout(resolve, delayMs)
          }),
        ])
      }
    }
  } finally {
    clearTimeout(timer)
    clearTimeout(delay)
    abort.removeEventListener('abort', cancel!)
  }
}
