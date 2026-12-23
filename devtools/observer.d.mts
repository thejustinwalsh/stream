import type { TreeFeed, TreeConnection } from '@automata-pinata/stream'
import type { Graph, GraphOptions } from './graph.mjs'

export type Metrics = Record<string, string | number | boolean>
export type Observation = { at: number; kind: string; id?: string; detail?: string }
export type World = {
  id: string
  state: 'detail' | 'proxy' | 'loading' | 'retiring' | 'hidden'
  distance: number | null
}
type ObservedConnection = Pick<TreeConnection, 'plan' | 'staged' | 'stats'>
export interface Snapshot {
  id: string
  name: string
  graph: Graph
  connections: {
    name: string
    active: string[]
    staged: string[]
    activeVersions?: Record<string, string>
    stagedVersions?: Record<string, string>
    revision: string | null
    stagedRevision: string | null
    blocked: { id: string; reason: string }[]
    stats: ReturnType<TreeConnection['stats']>
  }[]
  events: Observation[]
  metrics: Metrics
  worlds: World[]
}
export function createInspector(options?: {
  name?: string
  endpoint?: string
  token?: string
  interval?: number
}): {
  event(kind: string, id?: string, detail?: string): void
  snapshot(): Snapshot
  graph(
    source: Pick<TreeFeed, 'tree' | 'head'>,
    settings?: Pick<GraphOptions, 'capabilities'> & { now?: () => number },
  ): void
  connection<T extends ObservedConnection | Promise<ObservedConnection>>(name: string, value: T): T
  worlds(sample: () => readonly World[]): void
  metrics(sample: () => Metrics): void
  demand(sample: () => Iterable<string>): void
  dispose(): void
}
