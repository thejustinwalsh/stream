# Public API reference

[Package overview](../README.md) · [Live reads and ownership](live.md) · [Authoring and compilation](authoring.md)

Unless a subpath is shown, import from `@automata-pinata/stream`. Use the package entry points and their TypeScript declarations. The implementation directories are internal.

## Release trees

A `TreeSpec` has a stable `id`, an ordered list of `variants` and optional `parent`, `requires`, `available`, `channel`, `start` and `end` fields. Each variant names a capability and supplies JSON data and optional assets. The compiler records asset size, type and SHA-256 digest. Times are UTC epoch milliseconds in a half-open interval.

| Function                                                  | Contract                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createTree({ subscriber? })`                             | Creates a Loro replica. The subscriber form accepts incoming snapshots and updates and rejects local edits.                                                                                                                    |
| `buildTree(author, specs, policy?)`                       | Applies the complete desired preorder to a trusted author. Returns `base`, `snapshot`, `delta`, `changed`, all `objects` and `added` objects absent from the previous graph.                                                   |
| `checkCompatibility(rows, policy)`                        | Checks client and server profiles, capabilities, processors and timed requirements for roots or channel alternatives. Inspect `report.issues` on failure. A failed policy check in `buildTree` leaves the author unchanged.    |
| `projectTree(rows, { now, capabilities, processors? })`   | Chooses the first compatible variant for each eligible row. Returns ordered `active` rows, `blocked` reasons, `revision` and `nextChange`. Omit processors for operation-only checks or pass an empty list for raw bytes only. |
| `encodeRelease(build, previousHead?, { bootstrap? })`     | Returns `{ head, files }`. An unchanged build can reuse the prior head. A changed release includes its snapshot, applicable patch and new objects.                                                                             |
| `encodeCatchUp(baseSnapshot, targetSnapshot, targetHead)` | Produces an alternate patch and head for subscribers at a particular older checkpoint.                                                                                                                                         |
| `openTreeFeed({ read, preferBootstrap?, acceptHead? })`   | Follows verified heads through a stable read-only `feed.tree`. Supply `read(hash, { signal, size })` returning bytes or a promise.                                                                                             |
| `planRetention(history, { now, graceMs, inUse? })`        | Returns suggested `keep` and `retire` lists without changing storage. Supply a complete ledger of heads, publication times and asset hashes for all variants.                                                                  |

An author supports `insert`, `replace`, `move`, `remove` and `setAvailable`. Use `rows()` to inspect a replica, `version()` and `delta(from)` for incremental exchange and `receive(bytes)` to merge. A pending merge needs missing history. Keep a full `snapshot()` of the publisher. A compact `bootstrap()` suits new subscribers. Dispose replicas after use.

### Follow two releases

This example simulates an object store in memory. A publisher must retain earlier immutable files across incremental releases.

```js
import { buildTree, createTree, encodeRelease, openTreeFeed } from '@automata-pinata/stream'

const author = createTree()
const files = new Map()
const feed = openTreeFeed({ read: (hash) => files.get('objects/' + hash) })
let head

try {
  for (const color of ['teal', 'coral']) {
    const build = buildTree(author, [
      {
        id: 'accent',
        variants: [{ capability: 'color.v1', data: { color } }],
      },
    ])
    const release = encodeRelease(build, head, { bootstrap: true })
    for (const [path, bytes] of release.files) files.set(path, bytes)
    head = release.head
    await feed.update(head)
    console.log(feed.head.sequence) // 1, then 2
  }
} finally {
  feed.dispose()
  author.dispose()
}
```

Keep one trusted writer per lineage. Restore its last full checkpoint before publishing another edit. Upload immutable files first, then advance the mutable head. An `added` entry is relative to the previous graph, so ensure all referenced objects are actually present. Retain any release needed by live sessions or rollback. Public history may contain previous and scheduled content.

`await feed.update(head, signal?)` serializes changes, returns false for an identical head and rejects stale or conflicting sequences. It prefers a matching patch, then a compact bootstrap when enabled, then a full snapshot. An optional `acceptHead(head, signal)` can enforce a persistent cursor even on identical heads. A failed update preserves the previous replica. Feed updates leave a running connection’s installed values in place until the host prepares and commits.

## Tree connections

`await connectTree(tree, options)` accepts a replica or the stable `feed.tree`. Supply an `operations` table and asynchronous `read(hash, { signal, size })`. A synchronous operation receives `{ id, data, dependencies, assets, prepared }`. It returns JSON-compatible data that the connection copies into an immutable value. Use `dependencies` for parent and required operation results, `assets` for raw bytes and `prepared` for decoded assets, all keyed by ID.

Optional settings include `roots` for mandatory host features, `traits` for Koota selection names, `now`, `canActivate(next, current)`, `onFailure`, `processors`, `assetPool`, `stepBuffer`, `stepBuffers`, `concurrency` (default 3) and `maxBytes` (default 32 MiB). Keep the admission predicate synchronous. Use a host clock consistent with release windows.

| Method                                                           | Meaning                                                                                                                                                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request(selection)`, `peek(selection)`                          | Share a promise for first readiness or inspect state synchronously. See [selection and ownership](live.md#select-a-tree-projection) for the automatic first commit and manual admission paths. |
| `await prepare(selectionOrIds?)`                                 | Stage demanded roots and their transitive inputs. Omitting the argument requests all eligible rows. A false result indicates an abandoned or stale preparation.                                |
| `staged()`, `preview(value, tick, output?)`                      | Read the fresh candidate plan or run a scalar check on its program before approval.                                                                                                            |
| `commit()`, `discard()`                                          | Commit returns a boolean. It rechecks freshness, mandatory roots, required selection fields and host approval. Discard abandons the current proposal.                                          |
| `component(idOrTrait)`, `run(idOrTrait, frame)` | Resolve the committed output trait or synchronously evaluate one [structured module](authoring.md#compile-a-structured-system). A trait alone must identify a single output. |
| `placements()` | Read configured traits, keys and revisions for committed modules. Pass the desired list to [an instance owner](instances.md) at a safe boundary. |
| `get(idOrTrait)`, `active()`, `plan()`                                  | Inspect installed operation results, active IDs and the current activation plan.                                                                                                               |
| `prepared(feature, id)`, `retainPrepared(feature, id)`           | Borrow a processed value or hold it across commits with a `{ value, release }` lease when available.                                                                                           |
| `step(value, tick, output?)`, `stepBatch(tick, count?, output?)` | Execute the admitted rule chain as a scalar or update a caller-owned signed integer column in place.                                                                                           |
| `stats()`, `await dispose()`                                     | Inspect raw object counts, reserved bytes and work queues, then terminate the connection and release its owned resources.                                                                      |

**Admission matters.** The iterable form `prepare(['id'])` expresses demand. A prepared plan may still contain blocked rows from delivery or operation failures. Put mandatory roots in the connection options, use a required [view](live.md#select-a-tree-projection) field, or inspect the staged plan before committing. Multiple projections with independent admission policies need separate connections.

The lightweight `/live` entry shares `view`, `defer`, `readView`, `createScope` and `bindReact` with the package root. It also exports `openApplication` with the `ApplicationProjection` and `ApplicationFile` types, and `installAssetWorker` with the `AssetProcessor` and `AssetResult` types. The [live guide](live.md) covers `Scope<K,T>`, `Live<T>`, `LiveState<T>`, `Selection`, `Selected<S>`, `ViewRef<S>` and `UseLive`. The root also re-exports Koota’s own symbols. For `defineStream`, `Needs`, directives, `Release` and `openRelease`, see [static plan installation](authoring.md#install-a-static-plan-in-koota).

## Assets and delivery

`createAssetPool({ size?, maxQueued?, timeoutMs?, createWorker? })` starts workers on demand. Defaults are two workers, 32 queued jobs and 30 seconds per running job. Use `pool.prepare(type, bytes, signal)`, `stats()` and `dispose()`. Read the worker count from `parallelism`. `whenFull()` returns a promise to recheck capacity when saturated, otherwise `undefined`. The caller disposes a shared injected pool. A connection disposes its private pool.

Raw bytes bypass worker processing during connection staging. The built-in module worker handles UTF-8 `text`, `json`, `image` as an ImageBitmap and finite little-endian `f32` values as a Float32Array. Use the `/asset-worker` entry with a bundler that resolves module workers. To add custom types, import `installAssetWorker` from `@automata-pinata/stream/live` and call `installAssetWorker(processors)` once in your dedicated worker. This entry avoids loading the tree and its Wasm runtime in the worker. A processor takes an ArrayBuffer and returns `{ value, transfer? }` or a promise for that result.

The connection shares staging by digest and processor type. Workers receive a copy of verified bytes. For compound worker results, include each owned ImageBitmap once in the transfer list, even when multiple fields refer to it. The connection closes these transferred bitmaps after the final group or pin releases them, or on a discarded reply. It also closes top-level ImageBitmap results. A custom executor that bypasses the worker protocol manages its own nested resources. Direct callers of `pool.prepare` own the returned resources. The raw-byte budget excludes decoded values and GPU allocations.

`retryDelivery(read, options?)` passes a cancellation signal to one transport read. The defaults allow eight attempts and an absolute deadline 15 seconds from the call. Configure `maxAttempts` (1–32), `deadline`, `signal`, `shouldRetry` and `onProgress`. The default `isTransientDelivery` handles network failures, HTTP 408, 429 and 5xx responses. Cancellation, integrity and budget errors are terminal. The optional progress callback runs before backoff. Its result is never awaited and its failures leave retry decisions unchanged.

Return bytes or plain data that can be discarded safely. An abort or deadline can win even when a read has finished. Stream ignores late results and has no disposal hook for them. Pass the signal to the underlying transport and close any temporary resources inside the reader. Validate the data and acquire owned resources such as bitmap handles or cache leases only after `await retryDelivery(...)` succeeds.

Supported `onFailure` callbacks receive bounded `StreamFailure` fields such as stage, code, feature and status. Keep private transport details out of diagnostic messages.

## Integer programs

Register `integerSteps` in the operation table to accept checked Wasm steps. The `step.i32.v1` and `step.i32.v2` names are reserved. A dedicated same-origin browser reader is available through `openSystems`. See [effect compilation](authoring.md#compile-an-integer-effect).

Use `createStepBuffer(capacity)` for a fixed Wasm-backed Int32Array. Pass a distinct buffer per named output in `stepBuffers`, and `stepBuffer` for the unnamed chain. `stepBatch` updates the requested prefix and returns the same array. Omit the count for its full capacity. Buffers remain owned by the caller across commits. Provide separate buffers for each participant.

## Match and room admission

Supply a shared contract name, approved head, roots, operations, object reader and a compatible roster. The host controls participant identity, clock, message transport and permission to start. A matching receipt checks agreement on the staged content and contract. It cannot establish participant honesty.

1. For a single round call `await hostMatch(options)` and send `host.offer` over your transport. Each peer calls `await joinMatch(offer, runtime)` and returns its `receipt`. The host calls `ack(id, receipt)` for each participant. `leave(id)` clears that participant’s readiness before the start.
2. `host.start(now)` requires all expected acknowledgments and an eligible start time. Use its result to decide when to begin. The match supplies `digest`, `get`, `step`, `stepBatch` and asynchronous `dispose`.
3. For successive rounds use `createLiveRoom(options)` and `createLivePeer(options)`. Relay the room’s `await propose(...)` result. A peer uses `stage(offer)` or `ready(offer, retryOptions)` for retryable reads. A later `ready` supersedes the previous attempt. Relay the receipt to `room.ack`.
4. Call `room.tick(n, now)` starting at 1. If no frame is returned, retry the same tick. Send each returned frame to `peer.tick(frame)` in order. Only a matching start frame promotes the pending round. Call `finish()` on both sides at round end. A new proposal can prepare during an active round.
5. `room.setPlayers(roster)` affects the next admission. `room.upgradeWhenIdle({ contract, operations })` waits for an idle, empty roster. Dispose each session when finished.

## Independent resource slots

Use `await stream({ prepare, dispose? })` for host-owned resources without a release graph. A revision must uniquely identify an immutable shareable handle. The loader receives the revision and an AbortSignal and must resolve to a value other than `undefined`. Release partial work yourself on failure.

```js
import { stream } from '@automata-pinata/stream'

const pool = await stream({ prepare: (color) => ({ color }) })
let editing = false
const slots = pool.view({ canSwap: () => !editing })

try {
  await slots.prepare('accent', 'teal')
  slots.commit()
  editing = true
  await slots.prepare('accent', 'coral')
  slots.commit()
  console.log(slots.revision('accent')) // teal
  editing = false
  slots.commit()
  console.log(slots.get('accent').color) // coral
} finally {
  await pool.dispose()
}
```

`pool.view({ signal?, canSwap? })` creates an independent table. First installation bypasses the `canSwap` check. For replacement or voluntary removal, the synchronous veto receives a change, current value and incoming value (undefined for removal). Check initial eligibility separately. Atomicity is per slot. Group resources that must change together into one prepared handle.

`slots.prepare(key, revision)` resolves true for readiness, false for supersession or rejects on a current failure. `remove(key)` cancels pending work and schedules removal. `commit()` returns applied changes. `revision(key)`, `get(key)` and `each((value, key) => …)` inspect installed values. `slots.dispose()` immediately closes the view. `await pool.dispose()` closes all views and drains jobs. Even a loader that ignores cancellation must eventually settle. Cleanup should wait for outstanding readers and GPU work. Shutdown reports cleanup failures through an AggregateError.

## Application loading

For a Worker that serves application files, import `openApplication` and the `ApplicationProjection` and `ApplicationFile` types from `@automata-pinata/stream/live`. This path omits Koota, Loro and the Wasm kernel. The publisher can use `digest(value)` from `@automata-pinata/stream/compiler` for the lowercase SHA-256 of a UTF-8 string or a `Uint8Array`.

`openApplication(projection)` checks an application file manifest and returns `state`, `file(path)` and `verify(path, arrayBuffer)`. Import `createModuleDemand` from the package root. Calling `createModuleDemand({ onFailure?, observe? })` returns a function that coalesces concurrent imports for a feature. The JavaScript module loader owns completed modules.

`openNativeGroups(tree, pins, source)` opens build-pinned JavaScript and returns `{ modules, connection }`. Dispose the connection when its download lease can end. Imported modules remain in the document. `nativeWorkerProgram(tree, pin, source)` returns verified program bytes for the host to install in a worker. Use only trusted publishers and pins. See [native build tools](authoring.md#native-groups-and-application-files).

## Graph and diagnostics

- `/compiler` exposes `compileGraph`, `compileDependencies`, `compileSystems`, `buildEffect`, `digest`, `readGraph`, `nativeGroup`, `groupBindings`, `applicationGraph` and `bindImports` for Node.js. See [authoring](authoring.md).
- `/graph` exposes `graphFromRows(rows, options?)` and `toDot(graph)`. A graph reports eligibility and demand. Inspect live connection plans to establish current activation.
- `/devtools` exposes `createInspector(options?)`. Register graph, connection, world, metrics and demand samples. Capture events and snapshots, then call `dispose()`.
- `/inspector` exposes `startInspector(options?)` and `previewGraph(server, graph, events?, metrics?)`. The `stream-inspect` command starts the local inspector. Keep its private URL, descriptor and publisher credentials local. Call `await server.close()` to end a programmatic session.
- `stream-mcp` exposes read-only diagnostic tools. Start with `stream_sessions` and check freshness before interpreting a snapshot.
- `/oxlint` exports the default plugin with the `stream/pure-graph` rule.
