'use stream'

import { Alongside, Asset, Impulse, On, Requires, Surface } from '@automata-pinata/stream'
import { racing, Boost, Ice, Player, Race, Road, SnowTrail } from './traits.mjs'

export const road = racing.feature(
  Road,
  Asset({ id: 'deck', source: new URL('./winter-deck.json', import.meta.url) }),
  Asset({ id: 'collider', source: new URL('./winter-collider.json', import.meta.url) }),
)

// Neither author needs to know the other effect's ID or priority.
export const boost = racing.feature(Boost, Impulse({ amount: 75 }))
export const ice = racing.feature(Ice, Requires(Road), Surface({ keepPercent: 90 }))
export const race = racing.feature(Race, Requires(Ice), Requires(Boost))
export const snow = racing.feature(
  SnowTrail,
  Alongside(Race),
  On(Player),
  Asset({ id: 'flake', source: new URL('./snow.json', import.meta.url) }),
)

export default [race, road, boost, ice, snow]
