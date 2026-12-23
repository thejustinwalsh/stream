import type { Live } from './scope.js'
import { readView } from './selection.js'

// Structural types let DOM and Fiber inject the hooks from their own React 19 instance.
type ReactHooks = {
  use: <T>(source: Promise<T>) => T
  useSyncExternalStore: <T>(
    subscribe: Live<T>['subscribe'],
    getSnapshot: () => T,
    getServerSnapshot?: () => T,
  ) => T
}

/** Supply a stable server snapshot for SSR and hydration. */
export type UseLive = <T>(source: Live<T> | Promise<Live<T>>, getServerSnapshot?: () => NoInfer<T>) => T

/** Bind once outside render. The host owns the request and its lifetime. */
export function bindReact({ use, useSyncExternalStore }: ReactHooks) {
  const useLive: UseLive = (source, getServerSnapshot) => {
    // A late consumer can attach directly to an installed handle. React's
    // use() is only needed when the host supplies an asynchronous source.
    const live = 'read' in source ? source : use(source)
    return useSyncExternalStore(live.subscribe, live.read, getServerSnapshot)
  }

  // A child reads its parent's immutable selection and needs no second subscription.
  return { useLive, useView: readView }
}
