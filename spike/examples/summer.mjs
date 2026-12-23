'use stream'

import { Asset, Requires } from '@automata-pinata/stream'
import { racing, Race, Road } from './traits.mjs'

export default [
  racing.feature(Race, Requires(Road)),
  racing.feature(
    Road,
    Asset({ id: 'deck', source: new URL('./summer-deck.json', import.meta.url) }),
    Asset({ id: 'collider', source: new URL('./summer-collider.json', import.meta.url) }),
  ),
]
