'use stream'

import { Asset, DeferredUpdate, LiveUpdate, defineStream, trait } from '@automata-pinata/stream'

export const store = defineStream({
  Labels: trait({ version: 0 }),
  Rules: trait({ version: 0 }),
})

export default function release({ version }: { version: number }) {
  const file = Asset({ id: 'version', source: Uint8Array.of(version) })
  return [
    store.feature(store.Labels, LiveUpdate, file),
    store.feature(store.Rules, DeferredUpdate, file),
  ]
}
