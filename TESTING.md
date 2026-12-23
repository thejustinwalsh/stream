# Verify Stream independently

Run the commands from the repository root. The [GitHub Actions workflow](.github/workflows/verify.yml) runs on pushes and pull requests.

Use Node 26, npm, Rust with edition 2024 support and the WebAssembly target. A Chromium installation matching Playwright is required for the UI check. Supply BROWSER_PATH for an existing compatible Chromium binary. The tests start temporary local services. The packed consumer installs a temporary tarball and its dependencies. No host game, accounts, service credentials, hosted test data or release destination is required.

```sh
npm ci
rustup target add wasm32-unknown-unknown
npx playwright install chromium
npm run verify
```

On Linux CI, use `npx playwright install --with-deps chromium`.

## Narrow checks

The linked suites and workflow live in the source checkout. An installed npm tarball contains the compiled library and tools and omits the test inputs.

Build once with `npm run build` before executing individual suites. Rebuild after changing TypeScript or Rust. JavaScript tests import the actual generated dist artifacts and the package entry points.

| Command | Coverage |
| --- | --- |
| `npm test` | Builds the kernel and SDK, runs Rust, unit, compiler, loader, admission, tooling, type and example checks, then the seeded properties |
| `npm run test:unit` | Node tests for the SDK, compiler and tools |
| `npm run test:property` | Generated scenarios with the [replay helper](properties/seeds.mjs) |
| `npm run test:mutation` | Fresh baseline and isolated child processes for the [targeted faults](qa/mutations.mjs) |
| `npm run test:browser` | React DOM, server rendering and Koota attachment before and after publication in a browser |
| `npm run test:package` | Build a tarball, install in an empty project, type-check, compile, execute, inspect and serve the result on loopback |

## Generated cases

The default suite runs 17 properties with 48 independent cases each, or 816 cases from seed 20261220. The expanded CI settings use seed 0 and 256 runs per property for 4,352 cases. Each property assertion failure prints the case seed, the last operation and a command for replay. The runner does not shrink traces.

After building, replace `123` below with the reported case seed. The first command replays that case in every property. The second focuses on asset handling. The third reproduces the full CI sweep. The workflow runs the fourth command as a separate check for unhandled rejections across 10,240 additional asset cases.

```sh
STREAM_PROPERTY_SEED=123 STREAM_PROPERTY_RUNS=1 npm run test:property
STREAM_PROPERTY_SEED=123 STREAM_PROPERTY_RUNS=1 node --test 'properties/asset-*.test.mjs'
STREAM_PROPERTY_SEED=0 STREAM_PROPERTY_RUNS=256 npm run test:property
STREAM_PROPERTY_SEED=719065 STREAM_PROPERTY_RUNS=1024 node --unhandled-rejections=strict --test 'properties/asset-*.test.mjs'
```

- [Lifetime model](properties/scope.test.mjs) compares interleaved commands, completions and reentrant reads with an independent model.
- [Graph selections](properties/selection.test.mjs) check the expected parent and requires closure, sharing, missing assets, deferred and mandatory selections, supersession and stale work against the real tree and connection.
- [Budget checks](properties/budgets.test.mjs) cover byte limits across duplicate assets and the total worker capacity under backpressure.
- [Resource ownership](properties/asset-lifetime.test.mjs) models multiple views, repeated revisions, rejected and out-of-order loaders, cancellation, swap vetoes and asynchronous cleanup.
- [Loader recovery](properties/asset-loader.test.mjs) compares both boundaries with a model over 40 generated commands per case, varying demand, clock, vetoes and withdrawn releases. A separate schedule exercises preload, superseded decoders, expired fallback and delayed retirement. [Static publication tests](spike/koota.test.mjs) cover the ordering limits of restoring a plan without its head.
- [Asset delivery](properties/asset-delivery.test.mjs) exercises shared reads, integrity checks, buffer reuse, eviction and retry pressure. A controlled clock checks the read count one millisecond before each announced retry and again when it falls due. The schedules include progress observers that throw, reject or stay pending and readers that reject after abort or timeout. [Match checks](spike/match-ready.test.mjs) cover late failures after a race starts.
- [Lease handoff](properties/asset-handoff.test.mjs) races 24 borrowers at each of the raw and decoded asset boundaries. The test varies when two shared files succeed and fail, then cancels individual borrowers at 11 different points in the promise reactions. It checks for cleared leases, lost errors and lingering abort listeners.
- [Decoded leases](properties/asset-stage.test.mjs) track bitmap cleanup across owner cancellation and external pins. The decoder synchronously starts additional acquisitions before throwing or rejecting. Separate parallel stages compete for a shared pool with no queue and complete jobs in variable bursts. [Reentry tests](tests/asset-reentry.test.mjs) cover cancellation during startup, joining a busy decode and releasing a group again from inside decoder cleanup.
- [Worker scheduling](properties/asset-workers.test.mjs) checks FIFO order, transfer slices, crashes, late replies, timeouts and shutdown against a bounded queue model. Two observers must wake on release even if queued work immediately fills the slot. The test checks their callbacks after a turn of the event loop so a missing notification fails an assertion. A second schedule submits work from a worker factory and cancels or closes the pool before that factory returns.
- [Delivery](properties/feed.test.mjs) replays each release and checks it cannot cause another transfer.
- [Admission](properties/admission.test.mjs) varies roster size, acknowledgement order, departure, stale receipts and the exact eligibility window of a hidden dependency.

The generated asset suites drive the compiled SDK with controlled promises, in-memory reads and a scripted worker transport. They check SDK dispatch and ownership under these schedules. Browser scheduling, device memory pressure and real decoder implementations require separate integration tests.

## Mutation gate

The runner edits a disposable copy of the compiled SDK under dist. Each change exercises one specified failure mode, such as losing a required parent, releasing a shared asset too early, forgetting the host veto or starting a match with missing acknowledgements. It verifies an unchanged baseline first and runs the affected tests again with one edit. A mutation counts as detected only when a test assertion fails with the same test count. A timeout, ambiguous mutation site, failed baseline, process failure or an undetected edit fails the gate. If a source or compiler change moves an anchor, review and relocate the fault. Keep its original semantic meaning.

Run `npm run test:mutation` after a build to repeat the gate. It currently covers 134 targeted edits including seven checks for dynamic systems, trait identity and entity ownership, and 83 [asset lifecycle faults](qa/asset-mutations.mjs). For groups using properties the clean and modified runs both use the first eight cases from seed 20261220, independently of the larger CI sweep. Each child has a 30-second deadline.

The report defaults to `dist/mutations.json`. Set `STREAM_MUTATION_REPORT` to a writable filename to preserve it elsewhere. The report counts killed, surviving, invalid and inconclusive changes and includes the test names and failing assertions for each edit. The result applies to these specific faults. It gives no general line coverage, all-operator mutation score or performance guarantee. Browser random walks and end-to-end race checks belong to the integrating game.
