import type { Graph } from './graph.mjs'
import type { Metrics, Observation, Snapshot } from './observer.mjs'

export interface InspectorServer {
  url: string
  publisher: { endpoint: string; token: string }
  allowOrigin(origin: string): void
  publish(input: Snapshot): void
  close(): Promise<void>
}
export function startInspector(options?: { config?: string; origin?: string }): Promise<InspectorServer>
export function previewGraph(
  server: InspectorServer,
  graph: Graph,
  events?: Observation[],
  metrics?: Metrics,
): void
