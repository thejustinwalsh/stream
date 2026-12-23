# Stream

> [!WARNING]
> **Experimental research.** The API and file formats can change without notice. This repository may disappear at any time. If you build on it, keep a fork and pin the commit you tested.

Stream explores how to update a running game built with [Koota](https://github.com/pmndrs/koota). Imagine shipping a new road while a race is in progress. Stream can prepare the replacement in the background. The game decides when it is safe to switch.

## Try it with Koota

Use Node.js 26, npm and a Rust toolchain supporting the 2024 edition.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node examples/koota.ts
```

In the [runnable example](examples/koota.ts), a Koota query tracks pilots. The first attempt to swap roads fails because a pilot is on the old road. The second fails because a different pilot is inside the new road’s footprint. Once both areas are clear, the next commit replaces the road.

```ts
const resources = await stream({ prepare: road })
const flight = resources.view({
  canSwap: (_, current, next) => !occupied(current) && (next === undefined || !occupied(next)),
})
```

The example keeps two road descriptions in memory. For a distributed release, Stream can use a Loro tree to describe features, dependencies and references to immutable objects. A compiler handles a restricted set of TypeScript declarations. The host provides storage, rendering, networking and the policy for accepting a release.

The SDK is ESM and embeds a small Rust/Wasm kernel. This checkout pins the Koota canary it tests against. React and React Three Fiber are optional. See [authoring with traits](docs/authoring.md), [live reads](docs/live.md) and [verification](TESTING.md).

## Replace one rule locally

Save this example as `demo.mjs` in the built package directory, or in an application with the package installed. Run `node demo.mjs`. All content stays in memory.

```js
import { buildTree, connectTree, createTree, view } from '@automata-pinata/stream'

const tree = createTree()
function setLaps(laps) {
  buildTree(tree, [
    {
      id: 'race',
      variants: [{ capability: 'race.v1', data: { laps } }],
    },
  ])
}

setLaps(3)
const race = view({ rules: 'race' })
const connection = await connectTree(tree, {
  operations: { 'race.v1': ({ data }) => data },
  async read() {
    throw Error('This example has no external assets')
  },
})

try {
  const live = await connection.request(race)
  console.log(live.read().rules.laps) // 3

  setLaps(5)
  if (!(await connection.prepare(race))) throw Error('Preparation superseded')
  console.log(live.read().rules.laps) // 3

  // The host has reached the start of the next race.
  if (!connection.commit()) throw Error('Admission refused')
  console.log(live.read().rules.laps) // 5
} finally {
  await connection.dispose()
  tree.dispose()
}
```

The first `request` on a fresh connection attempts admission automatically. Use `prepare` **before** `request` when even the first install needs an explicit approval. Keep the same selection object to update an existing handle. A selection includes every required parent, dependency and asset, even when the UI only reads one field.

## Choose an integration

| Goal                                                                | Start here                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Wait once and read synchronously in a render loop                   | [Scopes and live handles](docs/live.md#own-a-keyed-scope)                               |
| Read part of a release, including optional fields and nested views  | [Tree selections](docs/live.md#select-a-tree-projection)                                |
| Use React Suspense, server snapshots or a Fiber frame callback      | [React and Fiber](docs/live.md#react-and-fiber)                                         |
| Demand a static plan through Koota traits                           | [Koota declarations and installation](docs/authoring.md#install-a-static-plan-in-koota) |
| Compile a checked integer rule or bundle trusted JavaScript         | [Authoring and compilation](docs/authoring.md)                                          |
| Publish updates, decode assets, agree on a round or inspect a graph | [Public API reference](docs/api.md)                                                     |
| Manage independent revision slots with an occupancy veto            | [Low-level handoff](docs/api.md#independent-resource-slots)                             |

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
