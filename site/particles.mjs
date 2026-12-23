import { createWorld } from 'koota'
import { LiveUpdate, Needs } from '@automata-pinata/stream'
import { Glow, Particle, sparks } from '../examples/glow.stream.ts'

// The site build embeds the compiled example. Tests can supply the same plan directly.
export async function createParticles({ plan, objects } = PARTICLE_RELEASE, { manual = false } = {}) {
  const world = createWorld()
  const glowing = world.query(Particle, Glow)
  const emitters = world.query(Needs(Glow))
  const particles = [] // Stable display order as entities enter and leave the query.
  let gate
  let reads = 0
  let bytes = null
  const session = await sparks.connect(
    world,
    {
      plan,
      async read(hash, { signal }) {
        reads++
        if (gate) {
          const { started, resume } = gate
          signal.addEventListener('abort', () => resume.resolve(), { once: true })
          started.resolve()
          await resume.promise
          signal.throwIfAborted()
        }
        return Uint8Array.from(objects[hash])
      },
    },
    {
      Glow(assets) {
        const [from, to] = assets.bytes('hues')
        bytes = [from, to]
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

  function commit() {
    const changes = session.commit(LiveUpdate)
    updateGlow()
    return changes
  }

  function state() {
    const result = {
      particles: particles.map((entity) => ({
        age: entity.get(Particle).age,
        hue: entity.get(Glow)?.hue ?? null,
      })),
      emitters: emitters.length,
      glowing: glowing.length,
    }
    if (!manual) return result
    let phase = 'idle'
    if (result.glowing) phase = result.emitters ? 'active' : 'withdrawing'
    else if (result.emitters) phase = gate ? 'reading' : 'ready'
    return { ...result, phase, reads, bytes: phase === 'idle' || gate ? null : bytes.slice() }
  }

  async function dispose() {
    await session.dispose()
    world.destroy()
  }

  async function drop() {
    if (!emitters.length) return
    emitters.toArray().pop().destroy()
    await session.ready()
  }

  if (manual) {
    return {
      spawn,
      state,
      dispose,
      commit,
      drop,
      async request() {
        if (emitters.length || glowing.length) return
        const pending = { started: Promise.withResolvers(), resume: Promise.withResolvers() }
        gate = pending
        world.spawn(Needs(Glow))
        // Cached bytes can reach ready() without another call to read().
        const ready = session.ready().then(() => {
          if (gate === pending) gate = undefined
        })
        await Promise.race([pending.started.promise, ready])
      },
      async deliver() {
        gate?.resume.resolve()
        await session.ready()
      },
    }
  }

  return {
    spawn,
    state,
    dispose,
    async addEmitter() {
      if (emitters.length === 2) return
      world.spawn(Needs(Glow))
      await session.ready()
      commit()
    },
    async removeEmitter() {
      if (!emitters.length) return
      await drop()
      commit()
    },
  }
}
