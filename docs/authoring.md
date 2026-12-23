# Authoring and compilation

[Package overview](../README.md) · [Live reads](live.md) · [API reference](api.md)

A static plan installs resources through Koota. A tree release uses a versioned replica and supports incremental updates. Choose one format for a given release directory. Both use a file named `head.json`, with different schemas.

| Source                                                                | Compiler output                                                     | Reader                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Koota feature declarations for assets, attachments and built-in rules | `compileGraph` returns a static plan, blobs and a compiler snapshot | `openRelease` or an in-memory `Release`, then `defineStream(...).connect`               |
| Features with a checked structured `System` | `compileSystems` with `target: "module"` generates ES modules and trait schemas | A tree connection with `modules: true` and one shared trait library |
| Features with a checked integer `Effect`                              | `compileSystems` returns tree specs and generated files             | `buildTree` + `encodeRelease`, then a tree connection with the corresponding operations |
| Plain `TreeSpec[]` from a trusted publisher                           | `buildTree` returns a checkpoint, delta and object maps             | [Tree feed and connection](api.md#release-trees)                                        |

## Install a static plan in Koota

A panel requests a chart. The chart needs a layout that supplies its column count. An optional accent can arrive separately. Save the declaration as `chart.stream.ts`.

```ts
'use stream'
import { Alongside, Asset, On, Requires, defineStream, required, trait } from '@automata-pinata/stream'

export const dashboard = defineStream({
  Panel: trait(),
  Chart: trait(required<{ columns: number }>()),
  Layout: trait(),
  Accent: trait({ color: '' }),
})

export default [
  dashboard.feature(dashboard.Chart, Requires(dashboard.Layout)),
  dashboard.feature(dashboard.Layout, Asset({ id: 'columns', source: Uint8Array.of(3) })),
  dashboard.feature(dashboard.Accent, Alongside(dashboard.Chart), On(dashboard.Panel)),
]
```

Save this host as `show.ts` beside the declaration and run `node show.ts` with Node.js 26. This local example imports its own trusted declaration to share Koota trait identities. A separate publisher and host can share a module containing only the traits and registry.

```ts
import { createWorld, DeferredUpdate, LiveUpdate, Needs } from '@automata-pinata/stream'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { dashboard } from './chart.stream.ts'

const { plan, blobs } = await compileGraph(new URL('./chart.stream.ts', import.meta.url))
const world = createWorld()
const session = await dashboard.connect(
  world,
  {
    plan,
    read(hash) {
      const bytes = blobs.get(hash)
      if (!bytes) throw Error('Missing asset')
      return bytes
    },
  },
  {
    Chart: (assets) => ({ columns: assets.bytes('columns')[0] }),
    Accent: () => ({ color: 'teal' }),
  },
)

try {
  const panel = world.spawn(dashboard.Panel, Needs(dashboard.Chart))
  await session.ready()
  await session.settled() // Wait for the optional accent, too.
  session.commit(DeferredUpdate)
  session.commit(LiveUpdate)
  console.log(world.get(dashboard.Chart)?.columns, world.get(panel, dashboard.Accent)?.color) // 3 teal
} finally {
  await session.dispose()
  world.destroy()
}
```

The chart and layout use the default policy, `DeferredUpdate`. The first commit installs the chart with its prepared layout. `Alongside` and `On` select `LiveUpdate`, so the second commit attaches the accent to each panel. This example waits for `settled()` to include the optional accent. A dashboard can commit the chart after `ready()` resolves and add the accent later.

### Choose when to commit

Pass the policy tag itself to `feature` and `session.commit`. For example, `dashboard.feature(dashboard.Chart)` and `dashboard.feature(dashboard.Chart, DeferredUpdate)` select the same policy. Both policies wait for the host to commit.

A headless worker can call `session.commit(LiveUpdate)` between records to update progress labels. It can call `session.commit(DeferredUpdate)` between batches to keep the same validation rules throughout each batch.

> **Migration.** The previous names remain aliases. Replace `NextFrame` with `LiveUpdate`, `session.nextFrame()` with `session.commit(LiveUpdate)` and `session.nextHeat()` with `session.commit(DeferredUpdate)`. Existing plans keep their format.

### Declare demand and dependencies

A `Needs(T)` tag on the world or an entity creates demand. Removing the last tag withdraws demand. A required group supplies its inputs to the requested resource. Request the dependency independently if you also need its own world trait. The loader counts demand separately in each connected world.

| Declaration                                       | Static plan behaviour                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `DeferredUpdate`                                  | Uses `session.commit(DeferredUpdate)`. This is the default for a feature without `On` or `Alongside`.                |
| `LiveUpdate`                                      | Uses `session.commit(LiveUpdate)`. Specify at most one policy per feature.                                           |
| `Requires(T)`                                     | Includes T and its prerequisites. Required features must share one policy and have overlapping activation windows.   |
| `Asset({ id, source, type? })`                    | Accepts bytes or a local file URL at build time. The release stores descriptors and immutable objects.               |
| `Window({ start?, end? })`                        | Uses UTC epoch milliseconds with an inclusive start and exclusive end. Supply at least one bound.                    |
| `Alongside(T)`                                    | Requests this optional feature with T. The feature uses `LiveUpdate` and T must use `DeferredUpdate`.                |
| `On(T)`                                           | Uses `LiveUpdate` to attach a trait to current and future matches. Removes only owned traits on exit.                |
| `Impulse({ amount })`, `Surface({ keepPercent })` | Use `DeferredUpdate`. The built-in rule accepts integer amounts from 0 to 1600 and percentages from 0 to 100.        |

### Own the session

`await dashboard.connect(world, release, decoders?, options?)` binds one registry to a world. Each decoder receives the verified asset inputs and an abort signal. Return a trait record or a promise for one. Tag traits can omit the decoder. Use `assets.bytes(id, group?)`, `json`, `prepared` or `retainPrepared`. Pass the group name for ambiguous asset IDs. Release retained values when their last reader stops.

- `ready()` returns the latest demand synchronization promise. `settled()` observes outstanding jobs. `update(release)` switches the desired plan and `sync()` reevaluates demand. Pass `auto: false` when the host schedules synchronization itself.
- `session.commit(policy)` applies prepared changes for that policy and returns change records. A synchronous `canActivate(type, plan, time)` can withhold a candidate. If a Koota listener throws, some writes can remain visible. Fix the listener and retry the same commit before you release borrowed values. The successful retry returns previously unreported changes.
- `stats()` reports object usage. The budget reserves space for directly watchable assets before optional assets. Shared digests count once. Allow space for a replacement while its predecessor is still borrowed. Skipped optional requests report a `plan` failure with code `budget` and `optional: true`.
- `await session.dispose()` withdraws owned traits and retires resources. An optional `retire(type, value)` can await host cleanup. If a listener interrupts withdrawal, correct it and retry disposal before destroying the world.

For a browser, `await openRelease('/content/chart/')` reads the static head and pins one verified plan. Inspect `release.head.sequence` for the publication number. Pass the entire release to `await session.update(release)` to follow a change.

Use a single writer and keep the same output directory for successive `stream build` calls. A new static head receives a positive `sequence`, starting at 1. Repeating a build of the current plan keeps the sequence. To roll back intentionally, publish the earlier plan again so it receives a higher sequence.

Once a session has a publication head it rejects older heads, different plans at the same sequence and updates that drop the head or sequence. It accepts a retry of the current publication, including after a failed download. A legacy head without a sequence can be opened and retried. Rebuild it once to start sequencing.

The host orders in-memory releases that omit the head. A plan revision identifies content and carries no publication sequence. When restoring from a cache, keep the last trusted head with its matching verified plan and pass both to `connect`. Restoring only the plan lets the first valid head establish the session's ordering even if that publication predates the cached content. Check freshness against a trusted source before accepting that first update if the cached sequence is unavailable.

## Keep trait identities across builds

`defineStream({ Chart, Layout })` keeps the original Koota objects. The frozen result exposes `dashboard.Chart === Chart`, and `dashboard.id(Chart)` returns the wire ID `Chart`. The compiler accepts direct trait reads like `Requires(dashboard.Layout)`. Creation order, Koota's numeric IDs and minified function names have no effect on IDs.

Local member names also select decoders. The frozen `dashboard.traits` table maps wire IDs to traits for `connectTree`. Save `dashboard.ids` as JSON to review the local names and their release IDs when changing a published registry.

- A shared scope such as `{ scope: 'report' }` generates `report.Chart`. Choose separate scopes for unrelated definitions in the same release.
- To match existing lower-case releases, `{ kebab: ['panel', 'module'] }` maps `ModuleDataSource` to `module.data-source`, `PanelChart` to `panel.chart` and `AxisLabel` to `axis-label`. Each uppercase letter begins a word. An empty list simply kebab-cases every name.
- A rename changes the generated ID. For a compatible rename, pin the previous ID with `defineStream({ Plot: Chart }, { ids: { Plot: 'report.Chart' } })`. Pins override both naming options. Existing explicit bindings such as `defineStream({ 'report.Chart': Chart })` still work.
- Avoid `feature`, `connect`, `traits`, `id`, `ids`, `then`, `constructor` and `prototype` as member names. Use a pin if a release needs one of those IDs. Duplicate wire IDs, duplicate bindings of one trait, and pins for absent members fail.

### Share dynamic traits

Keep one `createTraitLibrary()` for the lifetime of an application and supply it as `library` to each module-enabled tree connection. Use `library.bind({ Lamp })` to register a host trait by its wire ID before loading any matching module. A separate library owns separate identities.

```ts
import { createTraitLibrary, f32, trait, traitDefinition } from '@automata-pinata/stream'

const Lamp = trait({ x: f32(0), lit: false })
const library = createTraitLibrary({ Lamp })
const spec = traitDefinition('Lamp', Lamp)
const first = library.resolve([spec, { id: 'Marker', schema: {} }])
const next = library.resolve([{ id: 'Marker', schema: {} }])
console.log(first.Lamp === Lamp, first.Marker === next.Marker) // true true
```

Each definition contains an `id` and a `schema`. An empty schema defines a tag. Record fields accept string, boolean and finite number defaults or scalar numeric descriptors such as `{ type: 'f32', value: 0 }`. Factories, `required<T>()`, shared columns and tuples stay in the host. Use a fresh ID for changes to field names, storage or defaults. Each batch is checked before installation. Incompatible definitions leave the existing library intact. Removing a placement or unloading a module preserves the identity used by existing queries.

Typed numeric fields use the same precision for system outputs, dependent systems, live reads and Koota placements. The compiler checks numeric defaults before Koota converts them. Integer fields require an integer within the declared range. Float fields round to their storage precision and reject overflow. Plain numeric fields retain JavaScript number precision. All values must be finite.

## Link separately built features

Use `compileDependencies(path, { inputs? })` from `@automata-pinata/stream/compiler` when a publisher needs the edges from a Koota graph and supplies the referenced assets or modules separately. For example, save this as `panels.stream.ts`.

```ts
'use stream'
import { defineStream, Requires, trait } from '@automata-pinata/stream'

const dashboard = defineStream(
  { PanelChart: trait(), ModuleDataSource: trait() },
  { kebab: ['panel', 'module'] },
)
export default [dashboard.feature(dashboard.PanelChart, Requires(dashboard.ModuleDataSource))]
```

`compileDependencies('panels.stream.ts').get('panel.chart')` returns `['module.data-source']`. The result is a `Map<string, string[]>` in declaration order. Only `Requires` directives are allowed. Duplicate features, duplicate edges, cycles among declared features and unregistered traits fail compilation. The caller must resolve external IDs and check eligibility in the assembled release. Use `compileGraph` when the source must describe a complete static plan.

## Compile a structured system

Author this in `sky.stream.ts`. A host can know the Sky trait in advance or discover its definition in the release.

```ts
'use stream'
import { defineStream, System, trait } from '@automata-pinata/stream'

const world = defineStream({ Sky: trait({ phase: 0, illuminated: false }) })
export default [world.feature(world.Sky, System((input: { frame: { time: number } | null }) => ({
  phase: input.frame ? input.frame.time : 0,
  illuminated: true,
})))]
```

The Node compiler emits one `system.esm.v1` variant per declaration. Its `data.trait` describes the output and its `code` object contains generated JavaScript. Use `compileSystems('sky.stream.ts', {target:'module'})` to obtain specs for `buildTree`. Use `stream systems sky.stream.ts --target module --out graphics` to assemble a fresh directory.

The connection supplies prepared JSON in `assets` and prerequisite outputs in `dependencies`. During preparation, `input.frame` is `null`. A call to `reader.run` supplies its second argument in that field. Every branch must be a supported expression. Use literals, arrays, records, field reads, literal integer indexing, conditionals, logical and arithmetic operators and the math functions accepted by the compiler. No loops, external captures, arbitrary calls, promises or mutations are allowed. Return every field of the declared schema with the correct scalar type. This is a bounded language for trusted publishers.

```ts
import { connectTree, createInstances, createTraitLibrary } from '@automata-pinata/stream'

// The host supplies a replica, verified object transport and Koota world.
const library = createTraitLibrary()
const owner = createInstances(engine)
const reader = await connectTree(tree, {
  modules: true, library, operations: {}, roots: ['Sky'], read,
})
try {
  if (!await reader.prepare() || !reader.commit()) throw Error('Missing sky')
  owner.replace(reader.placements())
  const Sky = reader.component('Sky')
  if (!Sky) throw Error('Missing Sky trait')
  const initial = reader.get(Sky)
  const sampled = reader.run(Sky, { time: 3 })
} finally {
  owner.dispose()
  await reader.dispose()
}
```

Keep the connection and the [instance owner](instances.md) alive across updates. The example closes them at the end of a single session. For JSON assets pass an asset pool and include `'json'` in `processors`. `run` evaluates one committed module with its prepared dependencies and returns a value. The world and the rest of the graph stay unchanged. The initial preparation snapshot supplies placements. The host chooses the boundary at which to apply them. The browser must permit imports of generated blob modules. Releasing a plan drops references and leases. JavaScript engines control module reclamation.

## Compile an integer effect

Save the following as `offset.stream.ts`. The compiler checks the inline expression and captures its integer parameter. `Effect` belongs to the compiler’s declaration language. Supply the source file to the compiler.

```ts
'use stream'
import { Effect, defineStream, trait } from '@automata-pinata/stream'

const Offset = trait()
const { feature } = defineStream({ offset: Offset })

export default [
  feature(
    Offset,
    Effect({
      parameter: 7,
      step: (value: number, tick: number, amount: number): number =>
        tick === 0 ? (value + amount) | 0 : value,
    }),
  ),
]
```

Save the following as `run.mjs` beside the effect, then run `node run.mjs`.

```js
import { compileSystems } from '@automata-pinata/stream/compiler'
import { buildTree, connectTree, createStepBuffer, createTree, integerSteps } from '@automata-pinata/stream'

const { specs } = compileSystems(new URL('./offset.stream.ts', import.meta.url), { target: 'wasm' })
const tree = createTree()
const { objects } = buildTree(tree, specs)
const values = createStepBuffer(3)
const rules = await connectTree(tree, {
  operations: integerSteps,
  roots: ['offset'],
  stepBuffer: values,
  read: async (hash) => objects.get(hash),
})

try {
  if (!(await rules.prepare(['offset']))) throw Error('Superseded')
  if (!rules.commit()) throw Error('Rule unavailable')
  values.set([10, 20, 30])
  rules.stepBatch(0)
  console.log([...values]) // [17, 27, 37]
} finally {
  await rules.dispose()
  tree.dispose()
}
```

`compileSystems(path, { target, inputs?, assetRoots? })` with the integer targets accepts one checked signed-i32 `Effect` per feature, optional `Requires`, `Asset` and `Window`, and the default `DeferredUpdate` policy. The asset ID `code` is reserved. Arbitrary callbacks, Koota queries and automatic column binding are outside this compiler.

- `target: 'wasm'` generates `step.i32.v1` for the unnamed chain, in dependency order. Supply an `output` name on the effect to generate `step.i32.v2`. Each named output orders its steps by ascending integer `order`, defaulting to zero. Use a unique order within the output.
- `target: 'js'` generates `esm.v1` and a separate `files` map. Only unnamed outputs are supported. The caller must publish those files before advancing the head and supply a trusted JS host. Both targets convert the three inputs to signed i32.
- `buildEffect(source, fileName?)` compiles one TypeScript default function with three number inputs and one supported integer return expression. It returns `{ wasm, js }` bytes.

For same-origin Wasm releases, `await openSystems('/content/rules/')` returns a browser reader. `await rules.prepare(['offset'])` refreshes the head and returns a staged revision or `undefined`. Handle delivery errors and keep the previous plan. At the permitted boundary pass the authorized revision to `rules.commit(revision)`. Multi-user sessions require separate approval from the host.

## Publisher tools

The Node.js compiler lives at `@automata-pinata/stream/compiler`. The installed CLI is `stream`. In a source checkout, use `node spike/cli.mjs` in its place. For the files above, the following commands check a static plan and compile an independent Wasm release.

```sh
stream check chart.stream.ts
stream explain chart.stream.ts --root Chart
stream build chart.stream.ts --out release-chart
stream verify release-chart
stream systems offset.stream.ts --target wasm --out release-offset
stream graph release-offset --format dot
```

`verify` checks a static release. `systems` and `effect` require a new or empty output directory. `systems` creates a fresh tree. Use the programmatic API with a retained author replica and previous head to advance an existing lineage. `stream effect pulse.ts --out pulse` writes `step.wasm`, `step.mjs` and an index for a standalone effect.

The graph compiler parses source without executing the author’s module. Name declarations `*.stream.ts` or use a module-level `'use stream'` directive to opt into the Oxlint plugin’s `stream/pure-graph` rule. The compiler checks graph entries independently of lint configuration. Keep local helpers under the entry directory. Use plain inputs with string, finite number, boolean or independent `Uint8Array` values. Run the TypeScript checker separately.

Use a default import such as `import palette from './palette.bin' with { type: 'bytes' }` or a literal `new URL('./palette.bin', import.meta.url)` for static assets. Restrict `assetRoots` to directories containing public data. The entry directory is the default. The publisher enforces regular files, permitted extensions and resolved paths inside those roots. Imported JSON is validated. Explicit `Asset.type` overrides the import type.

### Native groups and application files

`nativeGroup(id, sources, requires?)` bundles trusted modules into a feature spec and a build pin. `groupBindings(groups, runtime)` generates the corresponding bundler plugin. The host controls which modules may execute.

Keep Koota traits and worlds in a shared host module. Pass their data to a native group and apply the results in the host. A self-contained group importing the Koota runtime would bundle a second copy, so the bundler rejects runtime imports from `koota` and its subpaths, including helpers and file paths that resolve inside the package. Type-only imports are allowed. Graph declarations can still import Koota constructors directly.

Inside a native group, place `'use stream'` at the start of an exported, named function to opt the module into a checked scalar subset. Each exported function needs the directive and explicit number or boolean parameters. Local scalar arrow helpers may use the same arithmetic subset. Marking an arrow, method or nested function directly fails compilation and linting. A module-level directive selects the graph compiler.

`applicationGraph(files, options?)` maps application files and static or lazy imports to tree specs. `bindImports(source, file, runtime, resolveId)` rewrites supported imports to demand a feature. The host serves the files and supplies the runtime. See [application loading](api.md#application-loading).
