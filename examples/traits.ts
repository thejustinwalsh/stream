// Only the game host reads and writes a running world.
import { Needs, type World, type Release } from '@automata-pinata/stream'
import { Player, Race, SnowTrail, track } from './roles.ts'

export async function play(world: World, release: Release) {
  const stream = await track.connect(world, release, {
    Race: () => ({ laps: 3 }),
    SnowTrail: () => ({ color: 'mint' }),
  })
  const pilot = world.spawn(Player, Needs(Race))
  await stream.ready()
  stream.nextHeat()
  stream.nextFrame()
  const laps: number | undefined = world.get(Race)?.laps
  const color: string | undefined = world.get(pilot, SnowTrail)?.color
  world.destroy(pilot)
  await stream.dispose()
  return { laps, color }
}
