import assert from 'node:assert/strict'
import { createWorld } from 'koota'
import { LiveUpdate, Needs } from '@automata-pinata/stream'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { Glow, Particle, sparks } from './glow.stream.ts'

const world = createWorld()
const glowing = world.query(Particle, Glow)
const { plan, blobs } = await compileGraph(new URL('./glow.stream.ts', import.meta.url))
const session = await sparks.connect(world, { plan, read: (hash) => blobs.get(hash)! }, {
  Glow(assets) {
    const [from, to] = assets.bytes('hues')
    return { from, to, hue: from }
  },
})

try {
  const older = world.spawn(Particle({ age: 0.75 }))
  const first = world.spawn(Needs(Glow))
  const second = world.spawn(Needs(Glow))

  await session.ready()
  assert.equal(glowing.length, 0)
  session.commit(LiveUpdate)

  const younger = world.spawn(Particle({ age: 0.25 }))
  glowing.each((particle, glow) => {
    glow.hue = glow.from + (glow.to - glow.from) * particle.age
  })
  console.log(older.get(Glow)?.hue, younger.get(Glow)?.hue) // 165 75

  first.destroy()
  await session.ready()
  session.commit(LiveUpdate)
  assert.equal(glowing.length, 2)

  second.destroy()
  await session.ready()
  session.commit(LiveUpdate)
  console.log(glowing.length, world.query(Particle).length) // 0 2
} finally {
  await session.dispose()
  world.destroy()
}
