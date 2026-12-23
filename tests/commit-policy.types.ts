// Compile-only checks for the two policy identities and deprecated forwards.
import {
  DeferredUpdate,
  LiveUpdate,
  NextFrame,
  defineStream,
  trait,
  type Change,
  type Release,
  type UpdatePolicy,
  type World,
} from '@automata-pinata/stream'

declare const world: World
declare const release: Release
const store = defineStream({ Theme: trait(), Rules: trait() })
store.feature(store.Theme, LiveUpdate)
store.feature(store.Rules, DeferredUpdate)
const session = await store.connect(world, release)
declare const policy: UpdatePolicy
const changes: readonly Change[] = session.commit(policy)
const old: typeof LiveUpdate = NextFrame
session.commit(old)
session.nextFrame()
session.nextHeat()
void changes
// @ts-expect-error A commit must name a policy.
session.commit()
// @ts-expect-error A wire value cannot select a policy.
session.commit('nextHeat')
// @ts-expect-error An ordinary Koota tag has no policy identity.
session.commit(store.Theme)
// @ts-expect-error Use the tag itself, never a Koota initializer tuple.
session.commit(LiveUpdate())
// @ts-expect-error Policy identities are distinct.
const wrong: typeof DeferredUpdate = LiveUpdate
// @ts-expect-error A declaration also needs an actual policy tag.
store.feature(store.Rules, store.Theme)
