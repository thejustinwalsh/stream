import type { StreamTree } from './tree.mjs'
import type { StreamJSON, ProjectedFeature, BlockReason } from './projection.mjs'
import type { Trait } from 'koota'
import type { Selection, Selected, Live, LiveState } from '@automata-pinata/stream'
import type { AssetPool, FailureReporter, Placement, createTraitLibrary } from '@automata-pinata/stream'
export type ActivationPlan = {
  readonly active: readonly (Pick<ProjectedFeature, 'id' | 'revision' | 'capability' | 'index'> & {
    readonly output?: string
    readonly order?: number
  })[]
  readonly blocked: readonly {
    readonly id: string
    readonly reason: BlockReason | 'delivery' | 'operation'
  }[]
  readonly nextChange: number | null
  readonly revision: string
}
export type TreeOperation = (args: {
  readonly id: string
  readonly data: StreamJSON
  readonly dependencies: ReadonlyMap<string, StreamJSON>
  readonly assets: ReadonlyMap<string, Uint8Array>
  readonly prepared: ReadonlyMap<string, unknown>
}) => StreamJSON
export interface TreeConnection {
  /** Run a committed pure JS module with its prepared inputs. */
  run(type: Trait | string, frame: StreamJSON): StreamJSON
  request<S extends Selection>(selection: S): Promise<Live<Selected<S>>>
  peek<S extends Selection>(selection: S): LiveState<Selected<S>>
  prepare(roots?: Iterable<string> | Selection): Promise<boolean>
  staged(): ActivationPlan | undefined
  /** Scalar admission check. Never mutates a batch column or the active program. */
  preview(value: number, tick: number, output?: string): number
  discard(): void
  commit(): boolean
  step(value: number, tick: number, output?: string): number
  /** Update the configured buffer in place. Count defaults to its full length. */
  stepBatch(tick: number, count?: number, output?: string): Int32Array
  get(id: string | Trait): StreamJSON | undefined
  component(type: Trait | string): Trait | undefined
  placements(): Placement[]
  prepared(feature: string, id: string): unknown
  /** Keep a decoded value alive across commits until release(). */
  retainPrepared(feature: string, id: string): { value: unknown; release(): void } | undefined
  active(): string[]
  plan(): ActivationPlan
  stats(): { bytes: number; objects: number; running: number; queued: number }
  dispose(): Promise<void>
}
export function connectTree(
  tree: Pick<StreamTree<{ id: string; available: boolean }>, 'version' | 'rows'>,
  options: {
    operations: Record<string, TreeOperation>
    /** Opt in to compiler-generated pure ES modules in this connection. */
    modules?: boolean
    library?: ReturnType<typeof createTraitLibrary>
    traits?: Readonly<Record<string, Trait>>
    roots?: Iterable<string>
    assetPool?: Pick<AssetPool, 'prepare'>
    processors?: readonly string[] | ReadonlySet<string>
    stepBuffer?: Int32Array
    stepBuffers?: Readonly<Record<string, Int32Array>>
    read(hash: string, options: { signal: AbortSignal; size: number }): Promise<Uint8Array>
    now?: () => number
    maxBytes?: number
    concurrency?: number
    canActivate?(next: ActivationPlan, current: ActivationPlan): boolean
    onFailure?: FailureReporter
  },
): Promise<TreeConnection>
