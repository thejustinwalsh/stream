type RecordBase = { readonly id: string; readonly available: boolean }
type Position = { parent?: string | null; index?: number }
export interface StreamTree<T extends RecordBase> {
  insert(record: T, position?: Position): void
  replace(record: T): void
  setAvailable(id: string, available: boolean): void
  move(id: string, position?: Position): void
  remove(id: string): void
  rows(): (T & { parent: string | null })[]
  /** Preserve all retained history. A shallow subscriber still emits a shallow snapshot. */
  snapshot(): Uint8Array
  /** Trim to the current frontier for fresh subscribers. Does not change this replica. */
  bootstrap(): Uint8Array
  /** Encoded Loro version vector for the applied changes. */
  version(): Uint8Array
  delta(from: Uint8Array): Uint8Array
  /** Merge a snapshot or update. If pending, request missing changes from version(). */
  receive(bytes: Uint8Array, mode?: 'snapshot' | 'shallow-snapshot' | 'update'): { pending: boolean }
  dispose(): void
}
/** Subscribers accept compact snapshots and future updates, but reject local edits. */
export function createTree<T extends RecordBase = RecordBase & Record<string, unknown>>(options?: {
  subscriber?: boolean
}): StreamTree<T>
