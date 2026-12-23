import assert from 'node:assert/strict'
import { createWorld } from 'koota'
import { Needs } from '@automata-pinata/stream'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { Glow, Particle, sparks } from './glow.stream.ts'

const world = createWorld()
const glowing = world.query(Particle, Glow)

function updateGlow() {
  glowing.each((particle, glow) => {
    glow.hue = glow.from + (glow.to - glow.from) * particle.age
  })
}

const { plan, blobs } = await compileGraph(new URL('./glow.stream.ts', import.meta.url))
const session = await sparks.connect(world, { plan, read: (hash) => blobs.get(hash)! }, {
  Glow(assets) {
    const [from, to] = assets.bytes('hues')
    return { from, to, hue: from }
  },
})

try {
  const older = world.spawn(Particle({ age: 0.75 }))
  const emitter = world.spawn(Needs(Glow))
  await session.ready()
  assert.equal(glowing.length, 0)

  session.nextFrame() // Attach Glow to existing particles and watch for new ones.
  const younger = world.spawn(Particle({ age: 0.25 }))
  updateGlow()
  assert.equal(older.get(Glow)?.hue, 165)
  assert.equal(younger.get(Glow)?.hue, 75)
  console.log('Particle hues', older.get(Glow)?.hue, younger.get(Glow)?.hue)

  emitter.destroy()
  await session.ready()
  session.nextFrame()
  assert.equal(glowing.length, 0)
  assert.equal(world.query(Particle).length, 2)
} finally {
  await session.dispose()
  world.destroy()
}
