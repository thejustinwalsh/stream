import type { Change, FailureReporter } from '@automata-pinata/stream'

type System =
  | { kind: 'impulse'; amount: number }
  | { kind: 'surface'; keepPercent: number }
  | { kind: 'attach'; to: string; trait: string }
export type Plan = {
  readonly revision: string
  readonly simDigest: string
  readonly speed: { rule: 'speed-v1'; impulse: number; keepPercent: number }
  readonly groups: readonly {
    id: string
    revision: string
    activate: 'nextHeat' | 'nextFrame'
    alongside?: string
    start: number | null
    end: number | null
    requires: readonly string[]
    assets: readonly { id: string; hash: string; size: number; type?: string }[]
    systems: readonly System[]
  }[]
}
export type ReleaseHead = {
  readonly schema: 1
  readonly revision: string
  readonly hash: string
  /** Absent only on legacy static releases. */
  readonly sequence?: number
}
export type Release = {
  /** The host orders headless releases. Restore the verified head with a cached
   * plan to reject older updates from the start of the new session. */
  readonly head?: ReleaseHead
  plan: Plan
  read(hash: string, options: { signal: AbortSignal }): Uint8Array | Promise<Uint8Array>
}
export type Inputs = { key: string; plan: Plan; blobs: ReadonlyMap<string, Uint8Array> }
export type Tuning = {
  now?: () => number
  preloadMs?: number
  maxBytes?: number
  concurrency?: number
  auto?: boolean
  onError?: (error: unknown, key?: string) => void
  onFailure?: FailureReporter
}
export interface Loader<T> {
  watch(...ids: string[]): Promise<void>
  unwatch(...ids: string[]): Promise<void>
  update(next: Release): Promise<void>
  sync(): Promise<void>
  settled(): Promise<PromiseSettledResult<unknown>[]>
  nextFrame(): readonly Change[]
  nextHeat(): readonly Change[]
  get(
    key: string,
  ): { value: T; plan: Plan; blobs: Inputs['blobs']; revision: string; optional: boolean } | undefined
  stats(): { bytes: number; objects: number; running: number; queued: number }
  dispose(): Promise<void>
}
export function loader<T>(
  release: Release,
  options: Tuning & {
    allowMissing?: boolean
    prepare(input: Inputs, signal: AbortSignal, releasePending: () => void): Promise<T>
    /** A synchronous write acknowledges that the host no longer borrows the outgoing handle. */
    publish?(key: string, value: T | undefined): void
    retire?(handle: { value: T }): void | Promise<void>
    canActivate?(key: string, plan: Plan, time: number): boolean
  },
): Promise<Loader<T>>
