import type { ProjectionAsset, BlockReason } from '../spike/projection.mjs'

export interface GraphOptions {
  now?: number
  capabilities?: readonly string[] | ReadonlySet<string>
  processors?: readonly string[] | ReadonlySet<string>
  roots?: string | Iterable<string>
  sequence?: number | null
}
export interface GraphNode {
  id: string
  parent: string | null
  requires: string[]
  alongside?: string
  activate?: 'nextFrame' | 'nextHeat'
  capability: string | null
  output?: string
  outputOrder?: number
  revision: string | null
  status: 'eligible' | 'blocked'
  reason: BlockReason | null
  order: number | null
  demanded: boolean
  assets: ProjectionAsset[]
  start: number | null
  end: number | null
}
export interface Graph {
  schema: 1
  revision: string
  sequence: number | null
  at: number
  nextChange: number | null
  nodes: GraphNode[]
}
export function graphFromRows(rows: readonly unknown[], options?: GraphOptions): Graph
export function toDot(graph: Graph): string
