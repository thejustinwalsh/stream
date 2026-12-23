import assert from 'node:assert/strict'
import test from 'node:test'
import { connectTree } from './connection.mjs'
import { createTree } from './tree.mjs'
import { buildTree } from './tree-build.mjs'
import { integerSteps } from './steps.mjs'

const file = (value) => ({ id: 'mesh', bytes: new Uint8Array([value]) })
const variant = (data, assets = [], capability = 'mesh@1') => ({ capability, data, assets })
const feature = (id, patch) => ({ id, variants: [variant(id)], ...patch })
const withFile = (id, byte) => feature(id, { variants: [variant(id, [file(byte)])] })

async function fixture(t, specs, options = {}) {
  const tree = createTree()
  const objects = new Map()
  function build(rows) {
    for (const [hash, bytes] of buildTree(tree, rows).objects) objects.set(hash, bytes)
  }
  build(specs)
  const failures = []
  const reads = []
  const client = await connectTree(tree, {
    operations: { 'mesh@1': ({ data }) => data },
    read: async (hash) => {
      reads.push(hash)
      return objects.get(hash)
    },
    onFailure: (event) => failures.push(event),
    ...options,
  })
  t.after(async () => {
    await client.dispose()
    tree.dispose()
  })
  async function activate(roots) {
    assert.equal(await client.prepare(roots), true)
    assert.equal(client.commit(), true)
  }
  return { tree, client, objects, reads, failures, build, activate }
}

test('reserved system rejects substitute handlers and aliases never execute bytes', async (t) => {
  const tree = createTree()
  t.after(() => tree.dispose())
  const decode = integerSteps['step.i32.v1']
  await assert.rejects(connectTree(tree, { operations: { 'step.i32.v1': (ctx) => decode(ctx) } }), /Reserved/)
  const { client, activate } = await fixture(
    t,
    [feature('value', { variants: [variant(3, [], 'parameter')] })],
    { operations: { parameter: decode } },
  )
  await activate(['value'])
  assert.equal(client.get('value'), 3)
  assert.equal(client.step(10, 0), 10)
})

test('root demand includes parents and prerequisites only, preserves shared bytes and retires cold roots', async (t) => {
  const { client, reads, activate } = await fixture(t, [
    withFile('world', 1),
    feature('track', { parent: 'world', requires: ['surface'] }),
    withFile('sky', 3),
    withFile('surface', 1),
    feature('future', { variants: [variant(null, [file(4)], 'mesh@2')] }),
  ])
  await activate(['track', 'track'])
  assert.deepEqual(client.active(), ['world', 'surface', 'track'])
  assert.equal(reads.length, 1)
  assert.equal(client.stats().bytes, 1)
  await activate(new Set(['surface']))
  assert.deepEqual(client.active(), ['surface'])
  assert.equal(client.get('track'), undefined)
  assert.equal(reads.length, 1)
  await activate('sky')
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(reads.length, 2)
  await activate([])
  assert.deepEqual(client.active(), [])
  assert.equal(client.stats().bytes, 0)
})

test('an inactive root schedules its wake without loading its otherwise eligible ancestors', async (t) => {
  let now = 1
  const { client, reads, activate } = await fixture(
    t,
    [
      withFile('mesh', 1),
      feature('surface', { requires: ['mesh'] }),
      feature('race', { requires: ['surface'], start: 10 }),
    ],
    { now: () => now },
  )
  await activate('race')
  assert.equal(client.plan().nextChange, 10)
  assert.deepEqual(client.active(), [])
  assert.deepEqual(reads, [])
  now = 10
  await activate('race')
  assert.deepEqual(client.active(), ['mesh', 'surface', 'race'])
  assert.equal(reads.length, 1)
})

test('values and plan are isolated, unchanged values are reused, dependency edits invalidate descendants', async (t) => {
  const calls = []
  let retained
  const world = withFile('world', 1)
  const track = feature('track', {
    parent: 'world',
    variants: [variant({ id: 'track', points: [1, 2] }, [file(1)])],
  })
  const sky = feature('sky')
  const { client, build, activate, reads } = await fixture(t, [world, track, sky], {
    operations: {
      'mesh@1': ({ data, dependencies, assets }) => {
        const id = data.id ?? data
        calls.push(id)
        if (id === 'sky') return { layers: ['clouds'] }
        const mesh = assets.get('mesh')
        const byte = mesh[0]
        mesh[0] = 99
        if (id === 'world') return { byte }
        if (!Object.isFrozen(data.points)) throw Error('Mutable operation data')
        retained = { bytes: [dependencies.get('world').byte, byte] }
        return retained
      },
    },
  })
  assert.deepEqual(client.active(), [])
  assert.equal(client.commit(), false)
  await activate()
  const oldTrack = client.get('track')
  const oldSky = client.get('sky')
  const oldPlan = client.plan()
  assert.deepEqual(oldTrack, { bytes: [1, 1] })
  retained.bytes[0] = 77
  assert.equal(oldTrack.bytes[0], 1)
  assert.throws(() => oldTrack.bytes.push(9), TypeError)
  assert.throws(() => {
    oldPlan.active[0].revision = 'edited'
  }, TypeError)
  build([sky, world, track])
  await activate()
  assert.equal(client.get('track'), oldTrack)
  assert.notEqual(client.plan().revision, oldPlan.revision)
  assert.deepEqual(calls, ['world', 'track', 'sky'])
  assert.equal(reads.length, 1)
  build([sky, withFile('world', 2), track])
  assert.equal(await client.prepare(), true)
  assert.equal(client.get('track'), oldTrack)
  assert.equal(client.commit(), true)
  assert.equal(client.get('sky'), oldSky)
  assert.deepEqual(client.get('track'), { bytes: [2, 1] })
  assert.deepEqual(calls, ['world', 'track', 'sky', 'world', 'track'])
  assert.equal(client.commit(), false)
})

test('crossing either time edge, a backward clock, or a changed tree forbids a stale commit', async (t) => {
  let now = 10
  const { client, tree, activate } = await fixture(
    t,
    [feature('sky'), feature('snow', { start: 11, end: 12 })],
    {
      now: () => now,
    },
  )
  assert.equal(await client.prepare(), true)
  now = 11
  assert.equal(client.commit(), false)
  await activate()
  assert.deepEqual(client.active(), ['sky', 'snow'])
  assert.equal(await client.prepare(), true)
  now = 12
  assert.equal(client.commit(), false)
  assert.deepEqual(client.active(), ['sky', 'snow'])
  await activate()
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(await client.prepare(), true)
  now = 11
  assert.equal(client.commit(), false)
  assert.equal(await client.prepare(), true)
  tree.setAvailable('sky', false)
  assert.equal(client.commit(), false)
  await activate()
  assert.deepEqual(client.active(), ['snow'])
})

test('a boundary can defer activation and editing the tree during approval requires fresh preparation', async (t) => {
  let gate = () => false
  const { client, tree, activate } = await fixture(t, [feature('sky')], {
    canActivate: (next, current) => gate(next, current),
  })
  assert.equal(await client.prepare(), true)
  assert.equal(client.commit(), false)
  assert.deepEqual(client.active(), [])
  gate = (next, current) => {
    assert.equal(next.active[0].id, 'sky')
    assert.deepEqual(current.active, [])
    return true
  }
  assert.equal(client.commit(), true)
  assert.equal(await client.prepare(), true)
  gate = () => {
    tree.setAvailable('sky', false)
    return true
  }
  assert.equal(client.commit(), false)
  assert.deepEqual(client.active(), ['sky'])
  gate = () => true
  await activate()
  assert.deepEqual(client.active(), [])
})

test('a stale in-flight candidate is rejected even when all of its bytes arrive intact', async (t) => {
  const loading = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { client, tree, objects, activate } = await fixture(t, [withFile('snow', 1), feature('sky')], {
    read: async (hash) => {
      loading.resolve()
      await resume.promise
      return objects.get(hash)
    },
  })
  const candidate = client.prepare()
  await loading.promise
  tree.setAvailable('snow', false)
  resume.resolve()
  assert.equal(await candidate, false)
  assert.equal(client.commit(), false)
  await activate()
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(client.stats().bytes, 0)
})

test('superseding a read aborts only the stale request, releases queued leases and leaves no failure', async (t) => {
  const loading = Promise.withResolvers()
  const reads = []
  const { client, failures, activate } = await fixture(
    t,
    [withFile('snow', 1), withFile('rain', 2), feature('sky')],
    {
      concurrency: 1,
      read: (hash, { signal }) => {
        reads.push(hash)
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          loading.resolve(signal)
        })
      },
    },
  )
  const pending = client.prepare(['snow', 'rain'])
  const signal = await loading.promise
  assert.equal(client.stats().queued, 1)
  await activate(['sky'])
  assert.equal(await pending, false)
  assert.equal(signal.aborted, true)
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(reads.length, 1)
  assert.deepEqual(failures, [])
  assert.deepEqual(client.stats(), { bytes: 0, objects: 0, running: 0, queued: 0 })
})

test('a ready but superseded candidate releases its byte budget before the next candidate reserves', async (t) => {
  const { client, activate, failures } = await fixture(t, [withFile('red', 1), withFile('green', 2)], {
    maxBytes: 1,
  })
  assert.equal(await client.prepare(['red']), true)
  await activate(['green'])
  assert.deepEqual(client.active(), ['green'])
  assert.deepEqual(failures, [])
  await client.dispose()
  assert.equal(client.stats().bytes, 0)
})

test('supersession releases completed leases even when another branch is still waiting for bytes', async (t) => {
  const loading = Promise.withResolvers()
  const replacement = feature('new', {
    variants: [variant('new', [{ id: 'mesh', bytes: new Uint8Array([3, 4]) }])],
  })
  const { client, objects, activate, failures } = await fixture(
    t,
    [withFile('ready', 1), withFile('waiting', 2), replacement],
    {
      maxBytes: 2,
      concurrency: 1,
      read: async (hash, { signal }) => {
        if (objects.get(hash)[0] !== 2) return objects.get(hash)
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          loading.resolve()
        })
      },
    },
  )
  const stale = client.prepare(['ready', 'waiting'])
  await loading.promise
  // Finish the first acquisition's microtasks, keeping the second read open.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(client.stats().bytes, 2)
  await activate(['new'])
  assert.equal(await stale, false)
  assert.deepEqual(client.active(), ['new'])
  assert.deepEqual(failures, [])
})

test('rejected async handlers are invalid operations and never cause an unhandled rejection', async (t) => {
  const { client, failures, activate } = await fixture(t, [feature('dust'), feature('sky')], {
    operations: {
      'mesh@1': ({ data }) => (data === 'dust' ? Promise.reject(new Error('Invalid handler')) : data),
    },
  })
  await activate()
  assert.deepEqual(client.active(), ['sky'])
  assert.deepEqual(client.plan().blocked, [{ id: 'dust', reason: 'operation' }])
  assert.deepEqual(
    failures.map(({ code }) => code),
    ['exception'],
  )
})

test('recycling a reader buffer cannot change cached bytes under a verified digest', async (t) => {
  const spec = (version) => feature('road', { variants: [variant(version, [file(4)])] })
  const { client, objects, reads, build, activate } = await fixture(t, [spec(1)], {
    operations: { 'mesh@1': ({ data, assets }) => [data, assets.get('mesh')[0]] },
  })
  await activate()
  assert.deepEqual(client.get('road'), [1, 4])
  objects.values().next().value.fill(99)
  // A different operation input forces materialization without a new fetch.
  build([spec(2)])
  await activate()
  assert.equal(reads.length, 1)
  assert.deepEqual(client.get('road'), [2, 4])
})

test('failed verification and invalid operations quarantine only their dependent branches and permit repair', async (t) => {
  const cells = [
    withFile('deck', 1),
    feature('bridge', { parent: 'deck' }),
    withFile('rocks', 1),
    feature('fog', { variants: [variant(false, [], 'fog@1')] }),
    feature('sky'),
  ]
  const { client, build, failures, objects, activate } = await fixture(t, cells, {
    operations: {
      'mesh@1': ({ data }) => ({ data }),
      'fog@1': ({ data }) => (data ? { density: 1 } : new Map()),
    },
  })
  const [key] = objects.keys()
  objects.set(key, new Uint8Array([0]))
  await activate()
  assert.deepEqual(client.active(), ['sky'])
  const sky = client.get('sky')
  assert.deepEqual(Object.fromEntries(client.plan().blocked.map((r) => [r.id, r.reason])), {
    deck: 'delivery',
    bridge: 'dependency',
    rocks: 'delivery',
    fog: 'operation',
  })
  assert.deepEqual(
    failures.map(({ stage, code }) => [stage, code]),
    [
      ['verify', 'integrity'],
      ['decode', 'exception'],
    ],
  )
  assert.equal(client.stats().bytes, 0)
  build([...cells.slice(0, 3), feature('fog', { variants: [variant(true, [], 'fog@1')] }), feature('sky')])
  await activate()
  assert.deepEqual(client.active(), ['deck', 'bridge', 'rocks', 'fog', 'sky'])
  assert.equal(client.get('sky'), sky)
  build([feature('sky')])
  await activate()
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(client.get('sky'), sky)
  assert.equal(client.stats().bytes, 0)
})

test('discard cancels an in-flight read and releases a staged proposal while keeping the active revision', async (t) => {
  const started = Promise.withResolvers()
  const { client, activate, objects } = await fixture(
    t,
    [withFile('live', 1), withFile('next', 2), withFile('loading', 3)],
    {
      read: async (hash, { signal }) => {
        if (objects.get(hash)[0] !== 3) return objects.get(hash)
        started.resolve(signal)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      },
    },
  )
  await activate('live')
  const active = client.plan()
  const loading = client.prepare('loading')
  const signal = await started.promise
  client.discard()
  assert.equal(await loading, false)
  assert.ok(signal.aborted)
  assert.ok(await client.prepare('next'))
  assert.equal(client.stats().bytes, 2)
  client.discard()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(client.stats().bytes, 1)
  assert.equal(client.staged(), undefined)
  assert.equal(client.commit(), false)
  assert.equal(client.plan(), active)
})

test('retaining one decoded value survives withdrawal and releases only the requested asset', async (t) => {
  const assets = [1, 2].map((byte) => ({ id: 'item' + byte, type: 'image', bytes: Uint8Array.of(byte) }))
  const signals = new Map()
  const { client, activate } = await fixture(
    t,
    [feature('scene', { variants: [variant('scene', assets)] })],
    {
      assetPool: {
        prepare: async (_type, bytes, signal) => {
          signals.set(bytes[0], signal)
          return { byte: bytes[0] }
        },
      },
    },
  )
  await activate('scene')
  const hold = client.retainPrepared('scene', 'item1')
  assert.equal(hold.value, client.prepared('scene', 'item1'))
  assert.equal(client.retainPrepared('scene', 'missing'), undefined)
  await activate([])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(client.retainPrepared('scene', 'item1'), undefined)
  assert.equal(client.stats().bytes, 0)
  assert.equal(signals.get(2).aborted, true)
  assert.equal(signals.get(1).aborted, false)
  assert.equal(hold.value.byte, 1)
  hold.release()
  hold.release()
  assert.equal(signals.get(1).aborted, true)
})

test('an unrelated timer cannot starve a selection but scheduled prerequisites still invalidate it', async (t) => {
  let clock = 10
  const { client } = await fixture(
    t,
    [
      feature('theme', { start: 15, end: 19 }),
      feature('track', { requires: ['theme'] }),
      feature('radio'),
      feature('snow', { start: 11, end: 12 }),
    ],
    { now: () => clock },
  )
  assert.equal(await client.prepare(['radio', 'track']), true)
  assert.equal(client.staged().nextChange, 15)
  clock = 12
  assert.equal(client.commit(), true)
  assert.deepEqual(client.active(), ['radio'])
  assert.equal(await client.prepare(['track']), true)
  clock = 15
  assert.equal(client.commit(), false)
  assert.equal(await client.prepare(['track']), true)
  assert.deepEqual(
    client.staged().active.map((row) => row.id),
    ['theme', 'track'],
  )
  clock = 19
  assert.equal(client.commit(), false)
  assert.deepEqual(client.active(), ['radio'])
})
