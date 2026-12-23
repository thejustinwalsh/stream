import type { Release, ReleaseHead } from './loader.mjs'
import type { FailureReporter } from '@automata-pinata/stream'
export function fetchBytes(
  url: URL,
  limit: number,
  signal: AbortSignal,
  options?: { cache?: RequestCache; exact?: boolean },
): Promise<Uint8Array>
export function openRelease(
  directory: string | URL,
  options?: { signal?: AbortSignal; onFailure?: FailureReporter },
): Promise<Release & { readonly head: ReleaseHead }>
