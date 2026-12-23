import type { Plan } from './spike/loader.mjs'
import type { TreeSpec } from './spike/tree-build.mjs'
import type { GraphOptions, Graph } from './devtools/graph.mjs'

type Inputs = Record<string, string | number | boolean | Uint8Array>
type AssetOptions = { assetRoots?: readonly (string | URL)[] }
type Target = 'wasm' | 'js'
/** Lowercase SHA-256 of exact bytes or a UTF-8 string. */
export function digest(value: string | Uint8Array): string
/** Read a Requires-only graph. The application supplies external dependencies. */
export function compileDependencies(path: string | URL, options?: { inputs?: Inputs }): Map<string, string[]>
export function compileSystems(
  path: string | URL,
  options: AssetOptions & { target: Target | 'module'; inputs?: Inputs },
): {
  specs: TreeSpec[]
  files: Map<string, string>
}
export function compileGraph(
  path: string | URL,
  options?: AssetOptions & { roots?: string[]; inputs?: Inputs },
): Promise<{
  plan: Plan
  blobs: Map<string, Uint8Array>
  snapshot: Uint8Array
}>
export function buildEffect(source: string, fileName?: string): { wasm: Uint8Array; js: Uint8Array }
export function readGraph(
  path: string,
  options?: GraphOptions & AssetOptions & { target?: Target; inputs?: Inputs },
): Promise<Graph>

export interface NativeGroup {
  spec: TreeSpec
  pin: import('./dist/native.js').NativePin
  files: string[]
}
export function nativeGroup(
  id: string,
  sources: Record<string, string>,
  requires?: string[],
): Promise<NativeGroup>
export function groupBindings(
  groups: readonly NativeGroup[],
  runtime: string,
): Promise<{
  name: string
  enforce: 'pre'
  load(file: string): string | undefined
  config(): { define: Record<string, string> }
}>
export function applicationGraph(
  files: readonly { path: string; bytes: Uint8Array; imports?: string[]; lazy?: string[] }[],
  options?: { entry?: string; capability?: string },
): TreeSpec[]
export function bindImports(
  source: string,
  file: string,
  runtime: string,
  resolveId: (id: string) => string,
): Promise<string | undefined>
