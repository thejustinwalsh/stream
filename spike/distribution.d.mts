import type { StreamTree } from './tree.mjs'
import type { TreeBuild } from './tree-build.mjs'

type ObjectRef = { readonly hash: string; readonly size: number }
export type TreeHead = {
  readonly schema: 1
  readonly sequence: number
  readonly state: string
  readonly snapshot: ObjectRef
  readonly bootstrap?: ObjectRef
  readonly patch?: ObjectRef & { readonly from: string }
}
/** Upload the immutable files first, then update the mutable JSON head. */
export function encodeRelease(
  build: TreeBuild,
  previousHead?: TreeHead,
  options?: { bootstrap?: boolean },
): {
  head: TreeHead
  files: Map<string, Uint8Array>
}
/** Publish an alternate patch and head for a specific older checkpoint. */
export function encodeCatchUp(
  baseSnapshot: Uint8Array,
  targetSnapshot: Uint8Array,
  targetHead: TreeHead,
): {
  head: TreeHead
  files: Map<string, Uint8Array>
}
export type TreeFeed = {
  readonly head: TreeHead | undefined
  readonly tree: Pick<StreamTree<{ id: string; available: boolean }>, 'rows' | 'version' | 'snapshot'>
  /** Resolve false for an identical head. A rejected release leaves the previously applied tree intact. */
  update(head: unknown, signal?: AbortSignal): Promise<boolean>
  dispose(): void
}
export function openTreeFeed(options: {
  preferBootstrap?: boolean
  /** Called after verification and before commit, also for unchanged heads.
   * Throw to reject a replay behind a persistent cursor shared across tabs. */
  acceptHead?(head: TreeHead, signal: AbortSignal): void | Promise<void>
  read(hash: string, options: { signal: AbortSignal; size: number }): Uint8Array | Promise<Uint8Array>
}): TreeFeed
