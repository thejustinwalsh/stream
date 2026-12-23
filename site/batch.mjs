import { createWorld } from 'koota'
import { DeferredUpdate, LiveUpdate, Needs } from '@automata-pinata/stream'
import { store } from './batch.stream.ts'

// The service decides when a batch ends. The SDK decides which changes are ready.
export async function createBatch([initial, update] = BATCH_RELEASES) {
  const world = createWorld()
  const { Labels, Rules } = store
  let reads = 0
  let target = initial.version
  let busy = false
  let vetoed = false

  function release({ plan, objects }) {
    return {
      plan,
      read(hash) {
        reads++
        return Uint8Array.from(objects[hash])
      },
    }
  }
  const decode = (assets) => ({ version: assets.bytes('version')[0] })
  const session = await store.connect(
    world,
    release(initial),
    { Labels: decode, Rules: decode },
    {
      canActivate(type) {
        if (type !== Rules) return true
        vetoed = busy
        return !busy
      },
    },
  )
  async function dispose() {
    await session.dispose()
    world.destroy()
  }
  try {
    world.add(Needs(Labels), Needs(Rules))
    await session.ready()
    session.commit(LiveUpdate)
    session.commit(DeferredUpdate)
    busy = true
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
    async stage() {
      if (target === update.version) return
      await session.update(release(update))
      target = update.version
    },
    commit: session.commit,
    finish() {
      busy = false
    },
    dispose,
  }
}
