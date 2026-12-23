'use stream'

import { defineStream, required, trait } from '@automata-pinata/stream'

export const Player = trait()
export const Race = trait(required())
export const SnowTrail = trait({ color: '' })
export const Road = trait()
export const Ice = trait()
export const Boost = trait()

export const racing = defineStream({
  race: Race,
  road: Road,
  ice: Ice,
  boost: Boost,
  player: Player,
  snow: SnowTrail,
})
