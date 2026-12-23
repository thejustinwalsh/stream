import type { TreeHead } from './distribution.mjs'

export type RetentionEntry = {
  readonly head: TreeHead
  /** Publication time in UTC milliseconds. */
  readonly publishedAt: number
  /** Complete asset digests for every variant, including reused bytes. */
  readonly objects: readonly string[]
}
export type RetentionOptions = {
  readonly now: number
  /** Minimum time to protect a release after its replacement is published. */
  readonly graceMs: number
  /** Release sequence numbers still needed by active sessions or rollback policy. */
  readonly inUse?: readonly number[] | ReadonlySet<number>
}
export type RetentionPlan = { keep: string[]; retire: string[] }
/** Recommend retention for a complete release ledger. Does not inspect or modify storage. */
export function planRetention(history: readonly RetentionEntry[], options: RetentionOptions): RetentionPlan
