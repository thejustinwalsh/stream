'use stream'

import { defineStream, trait, required } from '@automata-pinata/stream'

export const Player = trait()
export const Race = trait(required<{ laps: number }>())
export const Ice = trait()
export const SnowTrail = trait({ color: '' })
export const track = defineStream({ Race, Player, Ice, SnowTrail })
