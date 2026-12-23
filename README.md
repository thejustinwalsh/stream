# Stream

**Stream is an experimental TypeScript library for updating features while an app runs.** Declare which files and other features each one needs. Stream prepares and verifies the files, shares reads and tracks which features are still in use. Your app decides when to apply a change.

In a racing league, [double points can start while drivers are still racing](https://tjw.dev/stream/#batch). The server can change the scoreboard title immediately and keep the same scoring table for everyone in that race. Both values come from one file. The example uses [Koota](https://github.com/pmndrs/koota) traits to store the active values.

[Try it in the browser](https://tjw.dev/stream/) · [Run the example](#run-it-locally) · [Authoring](docs/authoring.md) · [API](docs/api.md)

> [!WARNING]
> **Experimental research.** APIs and file formats may change without notice. This repository may disappear at any time. Keep a fork and pin the commit you tested.

[![Two Koota emitters share a palette, with 12 particles matching Glow. Open the live demo.](docs/koota.jpg)](https://tjw.dev/stream/)

## Shared effects in Koota

Two emitters request `Glow` in the same Koota world. They share one palette. When one emitter disappears, the other keeps the glow active for every particle. After the last request ends, a commit removes only the `Glow` traits that Stream added.

### 1. Declare the feature with Koota traits

In [glow.stream.ts](examples/glow.stream.ts), `Requires(Palette)` tells Stream to load two hue values for `Glow`. `On(Particle)` tells Stream to attach `Glow` to existing particles and to any that join later.

```ts
'use stream'

import { trait } from 'koota'
import { Asset, defineStream, LiveUpdate, On, Requires } from '@automata-pinata/stream'

export const Particle = trait({ age: 0 }) // 0 at birth, 1 at the end of its life
export const Glow = trait({ from: 0, to: 0, hue: 0 })
const Palette = trait()
export const sparks = defineStream({ Particle, Glow, Palette })

export default [
  sparks.feature(Glow, Requires(Palette), On(Particle)),
  sparks.feature(Palette, LiveUpdate, Asset({ id: 'hues', source: Uint8Array.of(30, 210) })),
]
```

`On` selects `LiveUpdate`. Required inputs must use the same update policy, so the palette declares `LiveUpdate` too.

[Change one byte in the compiler](https://tjw.dev/stream/#compiler) and inspect the Loro map keys and group revisions. Then [send edits between two offline authors](https://tjw.dev/stream/#peers) and watch their version vectors converge.

### 2. Connect the graph to your world

[emitters.ts](examples/emitters.ts) compiles the declaration into a plan and a map of objects keyed by content hash. The reader looks up each object in memory. Stream checks the bytes before the `Glow` decoder reads them.

```ts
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
```

### 3. Commit the change and query the particles

`await session.ready()` waits for preparation. The query stays empty until `session.commit(LiveUpdate)` attaches `Glow`. The second particle joins the query as soon as it spawns.

```ts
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
```

## How updates reach a running app

1. **Publish the plan and its objects.** In a browser, pass `await openRelease('/content/sparks/')` to `sparks.connect()` in place of the in-memory release. See [static plans](docs/authoring.md#install-a-static-plan-in-koota).
2. **Prepare a replacement.** Call `await session.update(release)` with the new release. Stream loads the requested dependencies. If a download fails, the previous binding stays active while it remains eligible. [Try a failed delivery](https://tjw.dev/stream/#delivery).
3. **Commit by policy.** Call `session.commit(LiveUpdate)` for changes that can apply during a task. Call `session.commit(DeferredUpdate)` between tasks for changes that must wait. Your application schedules both calls. See [session behavior](docs/authoring.md#own-the-session).

For incremental edits to the graph itself, use the [Loro tree API](docs/api.md#release-trees). Each reader can request changes since its last version and fetch missing objects by hash.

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
| Wait once and read state synchronously during a task                | [Scopes and live handles](docs/live.md#own-a-keyed-scope)                               |
| Read part of a release, including optional fields and nested views  | [Tree selections](docs/live.md#select-a-tree-projection)                                |
| Use React Suspense, server snapshots or React Three Fiber           | [React and Fiber](docs/live.md#react-and-fiber)                                         |
| Demand a static plan through Koota traits                           | [Koota declarations and installation](docs/authoring.md#install-a-static-plan-in-koota) |
| Compile a checked integer rule or bundle trusted JavaScript         | [Authoring and compilation](docs/authoring.md)                                          |
| Publish updates, decode assets or inspect a graph                   | [Public API reference](docs/api.md)                                                     |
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
