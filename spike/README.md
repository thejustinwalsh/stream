# Stream in a running race

A designer adds a bridge to a course. The bridge needs pillars. Where do you edit the list of files to preload before the countdown?

**Leave the caller alone.** It still adds `Needs(Race)`. The next release describes the bridge and its dependencies. The loader follows the new references, reuses any identical bytes and hands the game one complete race at the next safe start. The [regression test](loader.test.mjs) does this with an extra unrelated file that must stay cold.

This walkthrough uses the [Rust/Wasm handoff kernel](../README.md), a JavaScript graph compiler, Loro for offline authoring and a Koota extension. See [Authoring and compilation](../docs/authoring.md) for a minimal typed example.

## Try it

Follow the [source checkout setup](../README.md#run-from-a-source-checkout) and run these commands from the SDK directory containing `package.json`.

```sh
node --test spike/loader.test.mjs
node spike/examples/run.mjs
```

The first command tests the loader. The second plays through a deliberately corrupted winter update in an isolated Koota world. The example uses local files and an in-memory release. See [Testing](../TESTING.md) for the rest of the suite.

### Follow the winter update

| Moment                             | Road center | Collider center | Speed | Pilots with snow |
| ---------------------------------- | ----------: | --------------: | ----: | ---------------: |
| Summer starts                      |           0 |               0 |  1500 |                0 |
| Winter collider fails verification |           0 |               0 |  1500 |                1 |
| Second pilot joins                 |           0 |               0 |  1500 |                2 |
| Repaired winter ready mid-race     |           0 |               0 |  1500 |                2 |
| Next heat starts                   |         −10 |             −10 |  1417 |                2 |

The coordinates and speeds are toy values. [Two authors](examples/run.mjs) contribute separate Loro snapshots. Each merge order and the clean build produce the same plan revision. The host has one speed writer. It sums impulses, caps at 1600, applies the strongest surface loss and rounds down once. An immediate write on each file arrival produces 1417 or 1425. Both compiled orders yield 1417.

### Author the winter event with Koota

Use the same traits for the compiler and for gameplay. The keys in `defineStream` give the release stable names. A shorthand record like `{ Race, Player }` works when those names match the release. The [winter example](examples/traits.mjs) uses aliases to preserve existing lower-case keys.

```ts
import { required, trait, Alongside, defineStream, On, Requires, Surface } from '@automata-pinata/stream'

const Player = trait()
const Race = trait(required<{ laps: number }>())
const Ice = trait()
const SnowTrail = trait({ color: '' })
const game = defineStream({ Race, Player, Ice, SnowTrail })

export default [
  game.feature(Race, Requires(Ice)),
  game.feature(Ice, Surface({ keepPercent: 90 })),
  game.feature(SnowTrail, Alongside(Race), On(Player)),
]
```

The [typed example](../examples/heat.stream.ts) imports its [shared traits](../examples/roles.ts). See [winter.mjs](examples/winter.mjs) for the JavaScript version with a mesh, collider, boost and flake file. The extension re-exports Koota's original functions and types. The compiler resolves trait references to names before writing Loro snapshots. Creation order, entity handles and Koota's numeric trait IDs stay local.

| Declaration                     | What happens                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Requires(Ice)`                 | Load the complete dependency tree and switch it as one unit with the parent.                                                   |
| `Asset({ id: 'deck', source })` | Hash a file URL or bytes at build time. A decoder can read the verified bytes by name.                                         |
| `Window({ start, end })`        | Restrict admission in UTC epoch milliseconds. Start is inclusive, end exclusive. Required windows intersect.                   |
| `NextFrame`                     | Switch independent presentation at a frame boundary. Gameplay defaults to the next heat.                                       |
| `Alongside(Race)`               | Prepare an optional frame effect whenever the race is requested. Inherit its window. A failed effect leaves the race playable. |
| `On(Player)`                    | Add the effect to current and future matching entities. Remove it on exit or expiry. Preserve any preexisting trait.           |

A frame effect may arrive while the old road is still active. Keep anything that must match collision inside the race. A required dependency contributes data to its parent. It only becomes a separate world resource if independently requested.

The compiler rejects empty required windows, cycles, missing dependencies, mixed boundaries, conflicting feature definitions, competing trait owners and unknown operations. Loro merges declarations. The compiler decides which combinations make sense. Binary assets remain immutable. Build a fresh complete release to replace or remove a feature. The additive authoring experiment has no general edit or deletion protocol.

### Keep graph helpers pure

Put graph code in `*.stream.ts`, `*.stream.mts`, `*.stream.js` or `*.stream.mjs`. A module-level `'use stream'` directive enables the same rule in an ordinary file. The [Oxlint plugin](../oxlint.mjs) checks the current editor buffer and follows local imports on disk. The CLI checks every entry and its imports, even without a marker or with a lint suppression.

Suppose two artists build the same ice effect. They should get the same release. In [heat.stream.ts](../examples/heat.stream.ts) they can write the following helper.

```ts
function traction(loss: number) {
  const retained = 100 - loss
  return Math.min(100, Math.max(0, retained))
}

track.feature(Ice, Surface({ keepPercent: traction(10) }))
```

The last line belongs in the exported graph array. Stream folds the call to `90` at build time. Only the surface data enters the release. Replacing the argument with `Math.random() * 10` fails with `stream/pure-graph` at the offending call. An unreachable branch containing that call also fails.

| Inside a checked module                                                                                              | In the trusted host                                                            |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Named imports of graph constructors, traits and checked local helpers with explicit file extensions                  | File and network reads, the clock, decoding, Koota world access and retirement |
| Constants, plain records and arrays, explicit parameters, one return, ternaries, numeric arithmetic and comparisons  | Loops, mutations, async work, dynamic calls and arbitrary third-party code     |
| `Math.abs`, `ceil`, `floor`, `max`, `min`, `round`, `sign`, `trunc`, literal relative asset URLs and `Uint8Array.of` | Policy decisions, live simulation state and approved release selection         |

Define helpers before use. The [checker](purity.mjs) rejects unrecognized constructs, recursion, mutable captures, getters, runtime trait IDs and functions stored in graph data. Its static checks cover both arms of a ternary and unused imports. Lowering has a 10,000-call budget and a 128-module limit. Use TypeScript separately to check types.

For dynamic inputs, see the [input factory test](purity.test.mjs). The host reads the approved pack and calls `compileGraph(file, { inputs })` with plain scalar values and bytes. A default graph factory destructures those named inputs. Stream copies the byte arrays and rejects callbacks, getters and shared buffers. Keep new gameplay operations in the installed host vocabulary.

**Enforcement boundary.** The [compiler](compiler.mjs) reads source and lowers a restricted expression language using approved constructors. It never imports the author's JavaScript. Ordinary JS imports and the low-level `compile(declarations)` API can only validate values that already exist. Use the checked path for authoring and releases. This is a deterministic authoring tool for trusted project files. It cannot prove arbitrary JavaScript pure or sandbox untrusted assets.

```sh
node --test spike/purity.test.mjs spike/oxlint.test.mjs
node spike/cli.mjs explain examples/heat.stream.ts
```

### Inspect exactly what will ship

```sh
node spike/cli.mjs check spike/examples/winter.mjs
node spike/cli.mjs explain spike/examples/winter.mjs --root race
node spike/cli.mjs build spike/examples/winter.mjs --root race --out dist/winter
node spike/cli.mjs verify dist/winter
node spike/examples/run.mjs dist/winter
```

One local writer verifies immutable `objects/<hash>` and `plans/<hash>.json` before replacing `head.json`. `verify` reads all selected files. The game reads only the pinned plan and demanded objects. `explain` shows why each group was selected. No command publishes remotely.

## Connect a Koota world once

For the typed graph above, a host with a Koota `world` and approved `release` can use the following code.

```ts
import { Needs } from '@automata-pinata/stream'

const stream = await game.connect(world, release, {
  Race: () => ({ laps: 3 }),
  SnowTrail: () => ({ color: 'mint' }),
})

const pilot = world.spawn(Player, Needs(Race))
await stream.ready()

// At heat formation
stream.nextHeat()
const laps = world.get(Race)?.laps

// At the start of each frame
stream.nextFrame()
const color = world.get(pilot, SnowTrail)?.color

// When leaving, destroy the requester or remove just its demand
world.remove(pilot, Needs(Race))
```

The [Koota race host](examples/host.mjs) decodes the real example files and checks the deck against its collider. In a browser, call the exported [`openRelease`](../docs/authoring.md) on a same-origin directory. The [Node CLI](cli.mjs) has a filesystem adapter with the same contract.

- **Declare interest.** Add `Needs(Race)` to any number of entities or to the world. The first requester starts preparation. The last removal retires the resource at its next boundary. A request may precede its release. Default and isolated worlds keep their own counts, effects and resource handles.
- **Read normal traits.** Use `world.get(Race)`, `world.query(Player, SnowTrail)` or `Read(Global(Race))`. Tags need no decoder. A data decoder returns the value of its registered trait. The inputs expose `json(id)`, `bytes(id)`, the selected plan and a read-only blob map. Supply an owning group as the second argument when file names overlap. The second decoder argument is an abort signal. Treat shared bytes and reference-valued effects as immutable.
- **Admit play.** Supply a synchronized `now` and optional `preloadMs` in the fourth argument of `connect`. The loader wakes at prewarm, start and expiry. `ready()` waits for required work requested now. Only `nextHeat()` or `nextFrame()` publishes a trait. Check the world before starting. A synchronous `canActivate(type, plan, time)` may veto admission. An expired race can finish before the next heat.
- **Follow releases.** On an approved notification call `await stream.update(await openRelease(path))`. Existing demand follows the new graph. Omitted roots withdraw at their boundary. Supply another approved release to roll back. A full release notification still comes from the host.
- **Manage memory.** Source bytes share reservations by digest. At capacity, a new race can preempt an unfinished cosmetic transfer. Readers must honor cancellation. If two revisions exceed `maxBytes`, the candidate fails and an eligible incumbent stays. The host's `retire(type, value)` may wait for a renderer or audio fence. Failed decoders clean up partial work. Await `stream.dispose()` at shutdown to observe cleanup errors.
- **Recover locally.** Required failures reject the current request. Optional failures reach `onError(error, key)`. Retry with `stream.sync()` or a new release. The test helper `stream.settled()` includes optional work. Keep it off the gameplay path.

### Observe delivery and runtime failures

Pass the same optional reporter to both entry points. The host supplies a bounded diagnostic queue and chooses where to send it. Stream has no default reporting destination.

```ts
import { openRelease, type StreamFailure } from '@automata-pinata/stream'

const onFailure = (failure: StreamFailure) => diagnostics.enqueue(failure)
const open = () => openRelease('/packages/', { onFailure })
const content = await game.connect(world, await open(), decoders, { onFailure })

// On the next approved release notification
await content.update(await open())
```

`openRelease` covers the head and plan. The connected loader covers object reads, verification, decoding, activation, retirement and runtime errors. A shared read reports once for its initiating feature. A retry is another attempt. Normal cancellations, supersession and a gate returning false are silent. Keep the callback short. Stream ignores thrown or rejected reporter errors and preserves the caller's existing catches and `onError` behavior.

Each frozen [event](../src/failures.ts) carries a stage and reason code. When available it includes the full release revision, object hash, HTTP status, optional flag and a lowercase feature key. It excludes URLs, exception text, stack traces and asset contents. Use stable developer-defined keys. Handle game exceptions outside Stream in the host.

## Before deploying a release

The example trusts local files and the host clock. Its hashes check content integrity. The application must authenticate the publisher, order releases and define rollback and revocation. In multiplayer, agree on the approved revision and the start tick for each round. Measure decoded memory and frame times on target devices separately from source bytes. Changes outside the installed set of operations require a compatible host.
