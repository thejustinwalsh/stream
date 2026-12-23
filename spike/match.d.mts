import type { TreeHead } from './distribution.mjs'
import type { TreeOperation } from './connection.mjs'
import type { StreamJSON } from './projection.mjs'
import type { RetryOptions, AssetPool } from '@automata-pinata/stream'
export type MatchOffer = Readonly<{
  head: TreeHead
  contract: string
  round: string
  at: number
  roots: readonly string[]
  capabilities: readonly string[]
  processors?: readonly string[]
  digest: string
}>
export type MatchReceipt = Readonly<{ round: string; digest: string }>
export type MatchRuntime = {
  contract: string
  operations: Record<string, TreeOperation>
  stepBuffer?: Int32Array
  stepBuffers?: Readonly<Record<string, Int32Array>>
  processors?: readonly string[]
  assetPool?: Pick<AssetPool, 'prepare'>
  cache?: Map<string, Uint8Array>
  maxBytes?: number
  signal?: AbortSignal
  read(hash: string, options: { signal: AbortSignal; size: number }): Promise<Uint8Array> | Uint8Array
}
export interface MatchState {
  step(value: number, tick: number, output?: string): number
  stepBatch(tick: number, count?: number, output?: string): Int32Array
  readonly digest: string
  get(id: string): StreamJSON | undefined
  dispose(): Promise<void>
}
export interface MatchHost extends MatchState {
  readonly offer: MatchOffer
  ack(id: string, receipt: MatchReceipt): boolean
  leave(id: string): void
  start(now: number): boolean
}
export function hostMatch(
  options: MatchRuntime &
    Pick<MatchOffer, 'head' | 'at' | 'round' | 'roots'> & {
      players: readonly RoomPlayer[]
    },
): Promise<MatchHost>
export function joinMatch(
  offer: MatchOffer,
  local: MatchRuntime,
): Promise<MatchState & { receipt: MatchReceipt }>
export type RoomPlayer = { id: string; capabilities: readonly string[]; processors?: readonly string[] }
export type RoomTick = MatchReceipt & { tick: number; start: boolean }
export type RoomState = Omit<MatchState, 'digest'> & { readonly digest: string | undefined }
export function createLiveRoom(
  options: MatchRuntime & {
    players: readonly RoomPlayer[]
    channel?: string
    latest?(): TreeHead | Promise<TreeHead>
    now?(): number
  },
): RoomState & {
  propose(
    input?: Partial<Pick<MatchOffer, 'head' | 'at' | 'roots'>> & {
      round?: string
      optional?: readonly string[]
    },
  ): Promise<MatchOffer>
  ack(id: string, receipt: MatchReceipt): boolean
  setPlayers(roster: readonly RoomPlayer[]): void
  upgradeWhenIdle(runtime: Pick<MatchRuntime, 'operations' | 'contract'>): void
  tick(n: number, now: number): RoomTick | undefined
  finish(): void
}
export function createLivePeer(options: MatchRuntime): RoomState & {
  finish(): void
  stage(offer: MatchOffer): Promise<MatchReceipt>
  /** Retry only failed transfers for this offer. A later ready call supersedes an unfinished attempt. */
  ready(offer: MatchOffer, options?: RetryOptions): Promise<MatchReceipt>
  tick(frame: RoomTick): void
}
