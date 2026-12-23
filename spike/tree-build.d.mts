import type { ProjectionRow, ProjectionVariant } from './projection.mjs'
import type { StreamTree } from './tree.mjs'
import type { CompatibilityPolicy } from './compatibility.mjs'

export type TreeAsset = { readonly id: string; readonly bytes: Uint8Array; readonly type?: string }
export type TreeVariant = Omit<ProjectionVariant, 'assets'> & { readonly assets?: readonly TreeAsset[] }
export type TreeSpec = Pick<ProjectionRow, 'id' | 'start' | 'end' | 'channel'> &
  Partial<Pick<ProjectionRow, 'parent' | 'available' | 'requires'>> & {
    readonly variants: readonly TreeVariant[]
  }
export type TreeBuild = {
  readonly base: Uint8Array
  readonly snapshot: Uint8Array
  readonly delta: Uint8Array
  readonly objects: Map<string, Uint8Array>
  /** Hashes absent from the previous tree. This does not probe a remote object store. */
  readonly added: Map<string, Uint8Array>
  readonly changed: boolean
}
/** Apply a complete preorder specification to the trusted single-writer author replica. */
export function buildTree(
  tree: StreamTree<{ readonly id: string; readonly available: boolean }>,
  specs: readonly TreeSpec[],
  policy?: CompatibilityPolicy,
): TreeBuild
