'use stream'

import { Asset, DeferredUpdate, LiveUpdate, defineStream, required, trait } from '@automata-pinata/stream'

export const store = defineStream({
  Labels: trait(required<{ version: number; title: string }>()),
  Rules: trait(required<{ version: number; points: [number, number, number] }>()),
})

export default function release({ race }: { race: Uint8Array }) {
  const file = Asset({ id: 'race', source: race })
  return [store.feature(store.Labels, LiveUpdate, file), store.feature(store.Rules, DeferredUpdate, file)]
}
