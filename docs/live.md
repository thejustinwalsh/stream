# Live reads and ownership

[Package overview](../README.md) · [API reference](api.md) · [Koota authoring](authoring.md)

A request answers when a value first becomes usable. The resulting `Live<T>` answers which snapshot is installed now. Keep the promise and handle for as long as their owner permits. Read the current snapshot again on each frame that needs it.

## Own a keyed scope

Use `createScope<K, T>()` when the host already has a loader or admission gate. In this example the host controls first publication and later updates.

```js
import { createScope } from '@automata-pinata/stream/live'

const colors = createScope()
const source = colors.request('accent')
colors.publish('accent', 'teal')

const accent = await source
const stop = accent.subscribe(() => {
  const state = colors.peek('accent')
  if (state.status === 'ready') console.log(state.live.read())
})
colors.publish('accent', 'coral') // prints coral
stop()
colors.remove('accent')
colors.dispose()
```

The host owns snapshot immutability. Replace the object when the value changes. Publishing the same value according to `Object.is` skips notification. Mutating an object in place can leave readers out of sync.

| Method                | Behaviour                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request(key)`        | Returns one native `Promise<Live<T>>` per key and lifetime. Concurrent readers share the promise.                                                                 |
| `peek(key)`           | Inspects `idle`, `pending`, `ready`, `failed` or `closed` without initiating work. Ready states carry `live`, failed states carry `error`.                        |
| `publish(key, value)` | Installs synchronously, including before a request. Resolves any waiting readers.                                                                                 |
| `publishAll(entries)` | Replaces the **entire** set of keys. Retires omissions, rejects duplicate keys and installs all changes before notifying observers. Dedicate a scope to that set. |
| `fail(key, error)`    | Rejects a pending first read or marks an idle key failed. A ready value remains readable after a failed refresh.                                                  |
| `remove(key)`         | Aborts pending work, rejects pending readers and invalidates this key’s handles. A later request starts a fresh lifetime.                                         |
| `dispose()`           | Closes every key. Late requests reject with `AbortError`.                                                                                                         |

For automatic first loading, supply `createScope({ start: (key, signal) => load(key, signal), signal: owner.signal, onError })`. `start` may return a value or a promise. The scope guards against stale completions after replacement, removal or disposal. Pass the per-key signal on to the transport. The outer signal closes the scope. Without `start`, the host must publish, fail or remove every pending key, including superseded requests.

A failed request keeps its rejected promise. Explicitly publish a recovered value or remove the key and request it again. A successful update keeps the same live handle. `live.subscribe(notify)` returns an unsubscribe function. Subscribers can also receive a removal notification. At that point an old handle’s `read()` and `subscribe()` throw `AbortError`. Check the current owner before reading. `onError` observes subscriber exceptions.

## Select a tree projection

Define the shape once. Each field selects a stable graph ID, a registered Koota trait or another view. Share the frozen `traits` registry from `defineStream` with the tree connection. A host resolves the `Chart` trait by object identity. Across separate builds, the string key `chart` is the release contract. The host operation validates the wire data and supplies the promised trait shape.

```ts
import {
  connectTree,
  defineStream,
  defer,
  readView,
  required,
  trait,
  view,
  type TreeFeed,
  type TreeConnection,
} from '@automata-pinata/stream'

const Chart = trait(required<{ columns: number }>())
const dashboard = defineStream({ chart: Chart })
const Card = view({ layout: Chart })
const Dashboard = view({ card: Card, legend: defer('legend') })

async function openDashboard(tree: TreeFeed['tree'], read: Parameters<typeof connectTree>[1]['read']) {
  return connectTree(tree, {
    roots: ['settings'],
    traits: dashboard.traits,
    read,
    operations: {
      'settings.v1': () => true,
      'chart.v1': ({ data }) => {
        if (typeof data !== 'number' || !Number.isSafeInteger(data) || data < 1) {
          throw Error('Expected a positive column count')
        }
        return { columns: data }
      },
      'legend.v1': ({ data }) => data,
    },
  })
}

async function firstCard(connection: TreeConnection) {
  const live = await connection.request(Dashboard)
  const snapshot = live.read()
  const { layout } = readView(Card, snapshot.card)
  const legend = snapshot.legend.status === 'ready' ? snapshot.legend.data : null
  return { columns: layout.columns, legend }
}
```

- `roots` on the connection names mandatory host prerequisites. The SDK adds them even if the selection omits them. A plain leaf is required. Unknown trait bindings and invalid identifiers fail selection. String IDs must match `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`, including deferred IDs.
- If a required selection ID has no row in the current release, `prepare` and a cold `request` reject before fetching assets and name that ID. Retry with `prepare` after fixing the ID or receiving a new release. A declared row blocked by scheduling or capabilities can still veto `commit()`.
- `defer(id)` still demands the field and its inputs. If unavailable, that field is `{ status: 'unavailable' }`. Success returns `{ status: 'ready', data }`. This controls admission only. Transfers share the same preparation and publication boundary. Required dependencies and other mandatory uses of the same ID remain required.
- A nested field holds an opaque `ViewRef`. Call `readView(Card, snapshot.card)` with the original child definition. The result belongs to that snapshot. Read the new parent snapshot after a replacement. Field masking limits what callers see through the selection. Use a separate authorization policy for sensitive data.
- Selecting a trait uses its registered ID. It does not add the trait to a Koota world. Read installed Koota state directly through `world.get(Chart)` or use the [static Koota adapter](authoring.md#install-a-static-plan-in-koota).

### Stage before the first read

A `TreeConnection` owns one aggregate projection. For manual admission start preparation, join the pending selection and inspect the candidate at the host boundary. The fragment below continues the previous example.

```ts
async function stageDashboard(connection: TreeConnection) {
  const staging = connection.prepare(Dashboard)
  const source = connection.request(Dashboard)
  if (!(await staging)) throw Error('Dashboard preparation superseded')
  return {
    source,
    admit: () => connection.commit(),
    discard: () => connection.discard(),
  }
}
```

Call `admit()` at the allowed boundary before awaiting an initial `source`. Waiting for it first would deadlock. The host owns serializing admission decisions. If another preparation can intervene, track the current intent and check `connection.staged()` before committing or discarding. Both commands act on the current candidate.

A temporary veto leaves a fresh proposal staged. Retry the commit at a later boundary or discard a rejected proposal. A merge or activation-window change can invalidate the proposal and require a new preparation. Consume errors from the request when abandoning an initial read. During a refresh of the same selection, existing readers keep their last snapshot until a successful commit.

A different selection requires an explicit `prepare(newSelection)` and `commit()`. A cold `request` alone cannot evict an active selection. A successful switch invalidates the previous selection’s live handle. Use independent connections for independently admitted projections. Dispose each connection when its owner ends.

## React and Fiber

Bind once to the host’s React 19 instance. Start the request in a loader or event handler and pass the stable promise through props. Render the component inside Suspense and an error boundary. A component mounted after admission can receive the installed handle directly.

```tsx
import * as React from 'react'
import { bindReact, type Live } from '@automata-pinata/stream/live'

const { useLive } = bindReact(React)
type Layout = Readonly<{ columns: number }>

export function ColumnCount({ source }: { source: Live<Layout> | Promise<Live<Layout>> }) {
  const layout = useLive(source)
  return <output>{layout.columns}</output>
}
```

`useLive` uses React’s `use` for a promise, then `useSyncExternalStore` with the installed handle’s subscription and snapshot reader. Supply a stable `getServerSnapshot` as the second argument for server rendering and hydration. The server and client must agree on the initial value. For nested fields, the returned `useView` is the same reference reader as `readView` and needs no additional subscription.

For high-frequency React Three Fiber motion, take the handle once with `React.use(source)` when given a promise. Inside an existing `useFrame` callback read `live.read()` synchronously. Keep admission in the owning scene. Unmounting a UI subscriber ends its subscription. The owner must also release the connection or scope when finished. Keep outgoing owners alive through any transition that still draws their scene.
