export type StreamJSON =
  | string
  | number
  | boolean
  | null
  | readonly StreamJSON[]
  | { readonly [key: string]: StreamJSON }
export type ProjectionAsset = {
  readonly id: string
  readonly hash: string
  readonly size: number
  readonly type?: string
}
export type ProjectionVariant = {
  readonly capability: string
  readonly assets: readonly ProjectionAsset[]
  readonly data: StreamJSON
}
export type ProjectionRow = {
  /** Server selection among compatible worlds uses preorder within a channel. */
  readonly channel?: string
  readonly id: string
  readonly parent: string | null
  readonly available: boolean
  readonly requires: readonly string[]
  readonly start?: number | null
  readonly end?: number | null
  readonly variants: readonly ProjectionVariant[]
}
export type ProjectOptions = {
  readonly capabilities: readonly string[] | ReadonlySet<string>
  /** Omit for legacy operation-only checks. An empty set allows raw bytes only. */
  readonly processors?: readonly string[] | ReadonlySet<string>
  /** UTC epoch milliseconds. */
  readonly now: number
}
export type ProjectedFeature = ProjectionVariant & {
  readonly id: string
  readonly parent: string | null
  /** Explicit prerequisites only. The parent also participates in ordering and revision. */
  readonly requires: readonly string[]
  /** Zero-based position in the authored preference list. */
  readonly index: number
  readonly revision: string
}
export type BlockReason =
  | 'invalid'
  | 'duplicate'
  | 'unavailable'
  | 'scheduled'
  | 'expired'
  | 'unsupported'
  | 'processor'
  | 'missing'
  | 'dependency'
  | 'cycle'
export type Projection = {
  readonly active: readonly ProjectedFeature[]
  readonly blocked: readonly { readonly id: string; readonly reason: BlockReason }[]
  readonly revision: string
  readonly nextChange: number | null
}
/** Project untrusted ProjectionRow data in authored preorder, quarantining invalid branches. */
export function projectTree(rows: readonly unknown[], options: ProjectOptions): Projection
/** @internal Producer-only validation and canonicalization of all variants. */
export function normalizeTreeRow(row: unknown): ProjectionRow
