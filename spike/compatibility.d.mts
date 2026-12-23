import type { BlockReason, ProjectionRow } from './projection.mjs'

export type CompatibilityProfile = {
  readonly id: string
  readonly role: 'client' | 'server'
  readonly capabilities: readonly string[]
  /** Omit for legacy operation-only checks. Pass [] for a raw-byte-only runtime. */
  readonly processors?: readonly string[]
}
export type CompatibilityRequirement = {
  /** The first eligible member of this channel is selected in published preorder. */
  readonly channel?: string
  /** Each explicit root is additionally required. */
  readonly roots?: readonly string[]
  readonly start?: number
  readonly end?: number
}
export type CompatibilityPolicy = {
  readonly profiles: readonly CompatibilityProfile[]
  readonly requirements: readonly CompatibilityRequirement[]
  /** Earliest UTC millisecond to inspect. */
  readonly at: number
}
export type CompatibilityIssue = {
  readonly at: number
  /** Zero-based index into the policy's requirements. */
  readonly requirement: number
  readonly channel?: string
  readonly root?: string
  readonly profiles: readonly string[]
  readonly role?: 'client' | 'server'
  readonly reason: 'upgrade' | 'no-common-world' | 'content'
  /** Candidate operations for blocked variants. Some may be alternatives. */
  readonly missingCapabilities: readonly string[]
  readonly missingProcessors?: readonly string[]
  readonly blocked: readonly { readonly id: string; readonly reason: BlockReason }[]
}
export type CompatibilityReport = {
  readonly ok: boolean
  readonly issues: readonly CompatibilityIssue[]
}
export function checkCompatibility(
  rows: readonly ProjectionRow[],
  policy: CompatibilityPolicy,
): CompatibilityReport
