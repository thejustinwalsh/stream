import { Alongside, On, Requires, Surface } from '@automata-pinata/stream'
import { Ice, Player, Race, SnowTrail, track } from './roles.ts'

function traction(loss: number) {
  const retained = 100 - loss
  return Math.min(100, Math.max(0, retained))
}

export default [
  track.feature(Race, Requires(Ice)),
  track.feature(Ice, Surface({ keepPercent: traction(10) })),
  track.feature(SnowTrail, Alongside(Race), On(Player)),
]
