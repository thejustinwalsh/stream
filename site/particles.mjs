import { createWorld } from 'koota'
import { Needs } from '@automata-pinata/stream'
import { Glow, Particle, sparks } from '../examples/glow.stream.ts'

// The site build embeds the compiled example. Tests can supply the same plan directly.
export async function createParticles({ plan, objects } = PARTICLE_RELEASE) {
  const world = createWorld()
  const glowing = world.query(Particle, Glow)
  const emitters = world.query(Needs(Glow))
  const particles = [] // Stable display order as entities enter and leave the query.
  const session = await sparks.connect(
    world,
    {
      plan,
      read: (hash) => Uint8Array.from(objects[hash]),
    },
    {
      Glow(assets) {
        const [from, to] = assets.bytes('hues')
        return { from, to, hue: from }
      },
    },
  )

  function updateGlow() {
    glowing.each((particle, glow) => {
      glow.hue = glow.from + (glow.to - glow.from) * particle.age
    })
  }

  function spawn(age = Math.random()) {
    particles.push(world.spawn(Particle({ age })))
    updateGlow()
  }

  for (let i = 0; i < 12; i++) spawn(i / 11)

  async function nextFrame() {
    await session.ready()
    session.nextFrame()
    updateGlow()
  }

  return {
    spawn,
    async addEmitter() {
      if (emitters.length === 2) return
      world.spawn(Needs(Glow))
      await nextFrame()
    },
    async removeEmitter() {
      if (!emitters.length) return
      emitters.toArray().pop().destroy()
      await nextFrame()
    },
    state() {
      return {
        particles: particles.map((entity) => ({
          age: entity.get(Particle).age,
          hue: entity.get(Glow)?.hue ?? null,
        })),
        emitters: emitters.length,
        glowing: glowing.length,
      }
    },
    async dispose() {
      await session.dispose()
      world.destroy()
    },
  }
}
