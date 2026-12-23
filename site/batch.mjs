import { createWorld } from 'koota'
import { DeferredUpdate, LiveUpdate, Needs } from '@automata-pinata/stream'
import { store } from './batch.stream.ts'

// Each race is one batch. The host awards the podium in two steps.
export async function createBatch([initial, update] = BATCH_RELEASES) {
  const world = createWorld()
  const { Labels, Rules } = store
  let reads = 0
  let target = initial.version
  let busy = false
  let vetoed = false
  let round = 0
  let awarded = []

  function release({ plan, objects }) {
    return {
      plan,
      read(hash) {
        reads++
        return Uint8Array.from(objects[hash])
      },
    }
  }

  const session = await store.connect(
    world,
    release(initial),
    {
      Labels({ json }) {
        const { version, title } = json('race')
        return { version, title }
      },
      Rules({ json }) {
        const { version, points } = json('race')
        return { version, points }
      },
    },
    {
      canActivate(type) {
        if (type !== Rules) return true
        vetoed = busy
        return !busy
      },
    },
  )

  function startNext() {
    if (busy) return
    awarded = [world.get(Rules).points[0]]
    round++
    busy = true
  }

  async function dispose() {
    await session.dispose()
    world.destroy()
  }
  try {
    world.add(Needs(Labels), Needs(Rules))
    await session.ready()
    session.commit(LiveUpdate)
    session.commit(DeferredUpdate)
    startNext()
  } catch (error) {
    await dispose()
    throw error
  }

  return {
    state: () => ({
      labels: world.get(Labels).version,
      rules: world.get(Rules).version,
      target,
      busy,
      vetoed,
      reads,
    }),
    scoreboard: () => ({
      title: world.get(Labels).title,
      points: [...world.get(Rules).points],
      awarded: [...awarded],
      round,
    }),
    async stage() {
      if (target === update.version) return
      await session.update(release(update))
      target = update.version
    },
    commit: session.commit,
    startNext,
    finish() {
      if (!busy) return
      const [, second, third] = world.get(Rules).points
      awarded.push(second, third)
      busy = false
    },
    dispose,
  }
}
