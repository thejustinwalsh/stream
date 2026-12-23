# Stream

**Stream loads features for a running [Koota](https://github.com/pmndrs/koota) world.** Spawn an entity with `Needs(Glow)` and Stream follows the dependencies, loads the palette and adds `Glow` to every particle at a frame boundary. When the last emitter disappears, Stream removes the traits it added. Your particle system keeps running.

[Try it in the browser](https://tjw.dev/stream/) · [Run the example](#run-it-locally) · [Authoring](docs/authoring.md) · [API](docs/api.md)

> [!WARNING]
> **Experimental research.** APIs and file formats may change without notice. This repository may disappear at any time. Keep a fork and pin the commit you tested.

[![Two Koota emitters share a palette, with 12 particles matching Glow. Open the live demo.](docs/koota.jpg)](https://tjw.dev/stream/)

## Who owns the glow?

Two emitters share a palette. One goes away while the other is still on screen. Which emitter should load the palette? Which should turn off the glow? What happens to particles born halfway through the effect?

Koota tracks which entities have which traits. Stream watches demand across the world and manages the lifetime of a feature and its dependencies. Your code decides what the effect does.

### 1. Declare the feature with Koota traits

[examples/glow.stream.ts](examples/glow.stream.ts)

```ts
'use stream'

import { trait } from 'koota'
import { Asset, defineStream, NextFrame, On, Requires } from '@automata-pinata/stream'

export const Particle = trait({ age: 0 }) // 0 at birth, 1 at the end of its life
export const Glow = trait({ from: 0, to: 0, hue: 0 })
const Palette = trait()
export const sparks = defineStream({ Particle, Glow, Palette })

export default [
  sparks.feature(Glow, Requires(Palette), On(Particle)),
  sparks.feature(Palette, NextFrame, Asset({ id: 'hues', source: Uint8Array.of(30, 210) })),
]
```

`Requires(Palette)` tells the loader which inputs to prepare. `On(Particle)` tells it which entities to update, including particles spawned later. `On` applies at a frame boundary, so the palette declares `NextFrame` too. Here the palette is two hue values. An asset can also point to a file at build time.

### 2. Connect the graph to your world

[examples/emitters.ts](examples/emitters.ts) runs the compiler and application together so you can try this without a server. The compiler checks the declaration and produces a plan and a map of objects keyed by content hash. The reader supplies bytes when Stream needs them. The decoder turns verified bytes into the initial value of the Koota trait.

```ts
import { createWorld } from 'koota'
import { Needs } from '@automata-pinata/stream'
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
```

### 3. Let a normal Koota query drive the effect

```ts
const older = world.spawn(Particle({ age: 0.75 }))
const emitter = world.spawn(Needs(Glow))

await session.ready()  // Preparation has finished. No particle has Glow yet.
session.nextFrame()    // Apply the prepared change to the world.

const younger = world.spawn(Particle({ age: 0.25 }))
glowing.each((particle, glow) => {
  glow.hue = glow.from + (glow.to - glow.from) * particle.age
})

console.log(older.get(Glow)?.hue, younger.get(Glow)?.hue) // 165 75

emitter.destroy()      // The last request for Glow is gone.
await session.ready()
session.nextFrame()
console.log(glowing.length, world.query(Particle).length) // 0 2

await session.dispose()
world.destroy()
```

The example waits explicitly to show each step. In a game loop, call `session.nextFrame()` at the start of a frame, then run your systems synchronously. A pending replacement can keep loading while the old effect runs. In the browser experiment, add a second emitter before destroying the first. The query still matches both particles until the last emitter goes away.

## How updates reach a running app

- **Build** — Compile the graph once and publish the plan and immutable objects. In the example the objects stay in memory. In the browser, pass `await openRelease('/content/sparks/')` from the Stream package to `sparks.connect()` in place of the in-memory release. See [publishing a plan](docs/authoring.md#install-a-static-plan-in-koota).
- **Prepare** — Call `session.update(release)` with the new release. Demand selects the required dependencies. Stream checks the bytes before passing them to the decoder. A failed download keeps the previous working binding while it remains eligible. [Exercise a failed delivery](https://tjw.dev/stream/#delivery).
- **Activate** — The host calls `nextFrame()` or `nextHeat()` at a safe point. The host still owns rendering, simulation, error handling and release policy. A throwing Koota listener can interrupt a change. See [session behavior](docs/authoring.md#own-the-session).
- **Edit the graph itself** — The [Loro tree API](docs/api.md) supports incremental graph changes and live selections. The Koota example above uses a compiled plan. The interactive article shows both paths separately.

## Run it locally

Use Node.js 26, npm and a Rust toolchain supporting the 2024 edition. This is a source checkout with a pinned Koota canary. There is no npm release.

```sh
git clone https://github.com/thejustinwalsh/stream.git
cd stream
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node examples/emitters.ts
npm run site:serve
```

Open [localhost:4173](http://127.0.0.1:4173/) for the interactive article. For the full verification suite see [Testing](TESTING.md).

## Choose an integration

| Goal                                                                | Start here                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Wait once and read synchronously in a render loop                   | [Scopes and live handles](docs/live.md#own-a-keyed-scope)                               |
| Read part of a release, including optional fields and nested views  | [Tree selections](docs/live.md#select-a-tree-projection)                                |
| Use React Suspense, server snapshots or a Fiber frame callback      | [React and Fiber](docs/live.md#react-and-fiber)                                         |
| Demand a static plan through Koota traits                           | [Koota declarations and installation](docs/authoring.md#install-a-static-plan-in-koota) |
| Compile a checked integer rule or bundle trusted JavaScript         | [Authoring and compilation](docs/authoring.md)                                          |
| Publish updates, decode assets, agree on a round or inspect a graph | [Public API reference](docs/api.md)                                                     |
| Delay a resource change while a user is editing                     | [Low-level handoff](docs/api.md#independent-resource-slots)                             |

## Package entry points

| Import                                 | Intended use                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@automata-pinata/stream`              | Runtime, releases, selectors, Koota exports, rooms and execution                          |
| `@automata-pinata/stream/live`         | Scopes, selectors, React bindings and the application gate without a graph or Wasm kernel |
| `@automata-pinata/stream/compiler`     | Trusted Node.js authoring and build tools                                                 |
| `@automata-pinata/stream/asset-worker` | Dedicated module worker entry for the built-in asset processors                           |
| `@automata-pinata/stream/graph`        | Graph data and DOT rendering                                                              |
| `@automata-pinata/stream/devtools`     | Optional observation inside the host                                                      |
| `@automata-pinata/stream/inspector`    | Local inspector server and graph preview                                                  |
| `@automata-pinata/stream/oxlint`       | Oxlint plugin for checked declarations                                                    |

**Trust boundary.** Object digests allow a reader to verify bytes against an approved release. The application must authenticate the release source and participants, authorize admission and protect any private content. JavaScript modules execute with host privileges. Keep executable pins and decoders under host control.

## License

[MIT](LICENSE). Dependencies retain their respective licenses.
