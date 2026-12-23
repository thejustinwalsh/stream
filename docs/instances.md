# Place a feature in a Koota world

Use one `createInstances(world)` owner for each independently replaceable set.
Keep network payloads and lazy feature outputs as plain data. Validate them and
bind local Koota traits in the host. At the next safe boundary, check that the
request is still current and admitted, then install the full selection once.

```ts
import { createInstances, trait, type World } from '@automata-pinata/stream'

const Track = trait({ x: 0 })
function tracks(world: World) {
  const instances = createInstances(world)
  return {
    install(rows: readonly { id: string; revision: string; x: number }[]) {
      instances.replace(
        rows.map(({ id, revision, x }) => ({
          key: id,
          revision,
          traits: [Track({ x })],
        })),
      )
    },
    get: instances.get,
    clear: instances.clear,
    dispose: instances.dispose,
  }
}
```

Keep keys unique in the selection. Change the revision whenever the initializer
changes. Reusing a key and revision preserves simulation state. Missing keys
retire their entities. External destruction makes `get` return `undefined` until
the next replacement. `clear()` allows reuse. `dispose()`, world destruction and
world reset end ownership.

Call mutations outside Koota walks, hooks and `world.defer`. New entities
initialize before old ones retire. A failed spawn rolls back the new entities.
Koota hooks can observe these changes. External side effects and completed
removals cannot be undone. Fix throwing removal hooks and retry the operation.
