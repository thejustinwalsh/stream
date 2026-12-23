import { Needs } from '@automata-pinata/stream'
import { createWorld } from 'koota/isolated'
import { tick } from '../plan.mjs'
import { racing, Player, Race, SnowTrail } from './traits.mjs'

export async function raceHost(firstRelease, onError) {
  const world = createWorld()
  let content
  async function dispose() {
    try {
      await content?.dispose()
    } finally {
      world.destroy()
    }
  }

  try {
    content = await racing.connect(
      world,
      firstRelease,
      {
        race: ({ json, plan }) => {
          const deck = json('deck')
          const collider = json('collider')
          if (!Number.isFinite(deck.center) || deck.center !== collider.center)
            throw Error('Incompatible road')
          return { deck, collider, speed: plan.speed }
        },
        snow: ({ json }) => json('flake'),
      },
      { onError },
    )
    world.add(Needs(Race))
    await content.ready()
  } catch (error) {
    await dispose()
    throw error
  }

  return {
    join: () => world.spawn(Player),
    trail: (pilot) => world.get(pilot, SnowTrail)?.color,
    update: (release) => content.update(release),
    settled: () => content.settled(),
    nextFrame: () => content.nextFrame(),
    nextHeat() {
      content.nextHeat()
      if (!world.get(Race)) throw Error('No verified road')
    },
    sample(speed = 1500) {
      const race = world.get(Race)
      return {
        deck: race.deck.center,
        collider: race.collider.center,
        speed: tick(speed, race),
        trails: world.query(Player, SnowTrail).length,
      }
    },
    dispose,
  }
}
