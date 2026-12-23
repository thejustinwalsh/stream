# Updating a chart

Start with the [Koota guide](../docs/authoring.md#install-a-static-plan-in-koota) to see how a panel requests a chart. The walkthrough here adds files, dependencies and recovery from an incomplete update.

## Run the example

After building the package, run the following commands from the repository root.

```sh
node spike/examples/run.mjs
node --test spike/examples.test.mjs
```

The [host](examples/host.mjs) adds `Needs(Chart)` once. The [initial chart](examples/basic.mjs) reads two JSON files, one for the series and one for the axis. The [next release](examples/scrolling.mjs) adds scroll settings and an optional highlight. The caller still requests the same chart.

The [demo](examples/run.mjs) deliberately returns invalid bytes for the new axis. The old series and axis stay together while the highlight reaches both panels. A retry prepares the corrected data. The host calls `nextHeat()` on refresh to install the new chart and `nextFrame()` to apply highlights.

| Action | Series center | Axis center | Scroll speed | Highlighted panels |
| --- | ---: | ---: | ---: | ---: |
| Show the initial chart | 0 | 0 | 1500 | 0 |
| Reject the invalid axis | 0 | 0 | 1500 | 1 |
| Add a second panel | 0 | 0 | 1500 | 2 |
| Prepare the corrected data | 0 | 0 | 1500 | 2 |
| Refresh the chart | −10 | −10 | 1417 | 2 |

Two authors contribute separate Loro snapshots. Both merge orders produce the same revision as a clean build. The built-in speed rule adds 75, caps the result at 1600, retains 90% and rounds down once. For an initial speed of 1500 that gives 1417.

## Inspect a local build

```sh
node spike/cli.mjs check spike/examples/scrolling.mjs
node spike/cli.mjs explain spike/examples/scrolling.mjs --root chart
node spike/cli.mjs build spike/examples/scrolling.mjs --root chart --out dist/scrolling
node spike/cli.mjs verify dist/scrolling
node spike/examples/run.mjs dist/scrolling
```

`explain` shows why the compiler selected each group. A local writer verifies immutable objects and plans before replacing `head.json`. The host reads only the pinned plan and demanded files. All commands run locally.

## Keep graph helpers pure

Put graph code in `*.stream.ts`, `*.stream.mts`, `*.stream.js` or `*.stream.mjs`. A module-level `'use stream'` directive enables the same rule in an ordinary file. The [Oxlint plugin](../oxlint.mjs) checks the current editor buffer and follows local imports on disk. The CLI checks every entry and its imports, even without a marker or with a lint suppression.

In [scrolling.mjs](examples/scrolling.mjs), the compiler evaluates `retained(10)` at build time. Only the resulting value of 90 enters the release. Calling `Math.random()` would fail with `stream/pure-graph` even in an unreachable branch.

| Inside a checked module                                                                                              | In the trusted host                                                            |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Named imports of graph constructors, traits and checked local helpers with explicit file extensions                  | File and network reads, the clock, decoding, Koota world access and retirement |
| Constants, plain records and arrays, explicit parameters, one return, ternaries, numeric arithmetic and comparisons  | Loops, mutations, async work, dynamic calls and arbitrary third-party code     |
| `Math.abs`, `ceil`, `floor`, `max`, `min`, `round`, `sign`, `trunc`, literal relative asset URLs and `Uint8Array.of` | Policy decisions, live application state and approved release selection         |

Define helpers before use. The [checker](purity.mjs) rejects unrecognized constructs, recursion, mutable captures, getters, runtime trait IDs and functions stored in graph data. Its static checks cover both arms of a ternary and unused imports. Lowering has a 10,000-call budget and a 128-module limit. Use TypeScript separately to check types.

For dynamic inputs, see the [input factory test](purity.test.mjs). The host reads the approved inputs and calls `compileGraph(file, { inputs })` with plain scalar values and bytes. A default graph factory destructures those named inputs. Stream copies the byte arrays and rejects callbacks, getters and shared buffers. Keep new operations in the installed host vocabulary.

**Enforcement boundary.** The [compiler](compiler.mjs) reads source and lowers a restricted expression language using approved constructors. It never imports the author's JavaScript. Ordinary JS imports and the low-level `compile(declarations)` API can only validate values that already exist. Use the checked path for authoring and releases. This is a deterministic authoring tool for trusted project files. It cannot prove arbitrary JavaScript pure or sandbox untrusted assets.

```sh
node --test spike/purity.test.mjs spike/oxlint.test.mjs
node spike/cli.mjs explain examples/chart.stream.ts
```

## Observe failures

See [authoring and compilation](../docs/authoring.md) for the host lifecycle, typed declarations, and release sequencing. A host can observe failures at both entry points.

```ts
import { openRelease, type StreamFailure } from '@automata-pinata/stream'

const onFailure = (failure: StreamFailure) => diagnostics.enqueue(failure)
const open = () => openRelease('/packages/', { onFailure })
const content = await dashboard.connect(world, await open(), decoders, { onFailure })

// On the next approved release notification
await content.update(await open())
```

`openRelease` covers the head and plan. The connected loader covers object reads, verification, decoding, activation, retirement and runtime errors. A shared read reports once for its initiating feature. A retry is another attempt. Normal cancellations, supersession and a gate returning false are silent. Keep the callback short. Stream ignores thrown or rejected reporter errors and preserves the caller's existing catches and `onError` behavior.

Each frozen [event](../src/failures.ts) carries a stage and reason code. When available it includes the full release revision, object hash, HTTP status, optional flag and a lowercase feature key. It excludes URLs, exception text, stack traces and asset contents. Use stable developer-defined keys. Handle application exceptions outside Stream in the host.
