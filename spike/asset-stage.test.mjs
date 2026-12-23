import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { createWorld } from 'koota/isolated'
import {
  Asset,
  buildTree,
  connectTree,
  createTree,
  defineStream,
  Needs,
  required,
  trait,
} from '@automata-pinata/stream'
import { compile } from './index.mjs'

function row(id, byte, type = 'vehicle.v1') {
  const assets = [{ id: 'mesh', bytes: Uint8Array.of(byte), type }]
  return { id, variants: [{ capability: 'vehicle', data: id, assets }] }
}

async function fixture(t, rows, prepare, options = {}) {
  const tree = createTree()
  const build = (rows) => buildTree(tree, rows).objects
  let objects = build(rows)
  const failures = []
  const assetPool = { prepare, dispose: t.mock.fn() }
  const client = await connectTree(tree, {
    operations: { vehicle: ({ prepared, assets }) => prepared.get('mesh')?.byte ?? assets.get('mesh')[0] },
    read: async (hash) => objects.get(hash),
    onFailure: (event) => failures.push(event),
    assetPool,
    ...options,
  })
  t.after(async () => {
    await client.dispose()
    tree.dispose()
    assert.equal(assetPool.dispose.mock.callCount(), 0)
  })
  async function activate(roots) {
    assert.ok(await client.prepare(roots))
    assert.ok(client.commit())
  }
  return {
    client,
    failures,
    activate,
    replace: (rows) => {
      objects = build(rows)
    },
  }
}

test('tree demand shares by type and hash until the last committed use', async (t) => {
  const jobs = []
  const rows = [
    row('left', 3),
    row('right', 3),
    row('title', 3, 'text'),
    row('raw', 3, 'bytes'),
    row('cold', 4),
  ]
  const { client, activate, failures } = await fixture(t, rows, async (type, bytes, signal) => {
    const value = { type, byte: bytes[0] }
    jobs.push({ signal, value })
    return value
  })
  assert.deepEqual(jobs, [])
  assert.ok(await client.prepare(['left', 'right', 'raw']))
  assert.equal(jobs.length, 1)
  assert.equal(client.prepared('left', 'mesh'), undefined)
  assert.ok(client.commit())
  const [{ value, signal }] = jobs
  assert.deepEqual(value, { type: 'vehicle.v1', byte: 3 })
  assert.equal(client.prepared('left', 'mesh'), value)
  assert.equal(client.prepared('right', 'mesh'), value)
  assert.equal(client.get('raw'), 3)
  assert.equal(client.stats().objects, 1)
  await activate(['right', 'title'])
  await turn()
  assert.equal(jobs.length, 2)
  assert.equal(client.prepared('right', 'mesh'), value)
  assert.equal(client.prepared('title', 'mesh'), jobs[1].value)
  assert.equal(jobs[1].value.type, 'text')
  assert.equal(signal.aborted, false)
  assert.ok(await client.prepare([]))
  assert.equal(signal.aborted, false)
  assert.ok(client.commit())
  await turn()
  assert.ok(jobs.every((job) => job.signal.aborted))
  assert.equal(client.stats().bytes, 0)
  await activate('right')
  assert.equal(jobs.length, 3)
  assert.notEqual(client.prepared('right', 'mesh'), value)
  assert.deepEqual(failures, [])
})

test('a failed replacement can be vetoed or admitted with only independent branches', async (t) => {
  const child = { ...row('wheel', 1), requires: ['car'] }
  let requireCar = true
  let broken = true
  let candidate
  const { client, activate, replace, failures } = await fixture(
    t,
    [row('car', 1), child, row('sky', 2)],
    async (_, bytes) => {
      if (broken && bytes[0] === 3) throw Error('invalid vehicle')
      return { byte: bytes[0] }
    },
    {
      canActivate(next) {
        candidate = next
        return !requireCar || next.active.some((n) => n.id === 'car')
      },
    },
  )
  await activate()
  const current = client.prepared('car', 'mesh')
  replace([row('car', 3), child, row('sky', 4)])
  assert.ok(await client.prepare())
  assert.equal(client.commit(), false)
  assert.equal(client.prepared('car', 'mesh'), current)
  assert.equal(client.get('sky'), 2)
  assert.deepEqual(candidate.blocked, [
    { id: 'car', reason: 'delivery' },
    { id: 'wheel', reason: 'dependency' },
  ])
  assert.deepEqual(
    failures.map(({ feature, stage }) => [feature, stage]),
    [['car', 'decode']],
  )
  requireCar = false
  assert.ok(client.commit())
  assert.deepEqual(client.active(), ['sky'])
  assert.equal(client.get('sky'), 4)
  broken = false
  await activate()
  assert.equal(client.get('car'), 3)
  assert.equal(client.get('wheel'), 1)
})

test('superseding a slow processor frees the byte budget and ignores late results', async (t) => {
  const started = Promise.withResolvers()
  const late = Promise.withResolvers()
  const { client, activate, failures } = await fixture(
    t,
    [row('old', 1), row('next', 2)],
    async (_, bytes, signal) => {
      if (bytes[0] === 1) {
        started.resolve(signal)
        await late.promise
      }
      return { byte: bytes[0] }
    },
    { maxBytes: 1 },
  )
  const old = client.prepare('old')
  const signal = await started.promise
  try {
    await activate('next')
    assert.ok(signal.aborted)
    assert.equal(client.get('next'), 2)
  } finally {
    late.resolve()
  }
  assert.equal(await old, false)
  await turn()
  assert.equal(client.commit(), false)
  assert.equal(client.prepared('old', 'mesh'), undefined)
  assert.deepEqual(client.active(), ['next'])
  assert.deepEqual(failures, [])
})

test('Koota decoders see prepared JSON and custom assets only on demand, before the heat', async (t) => {
  const Car = trait(required())
  const game = defineStream({ car: Car })
  const world = createWorld()
  const jobs = []
  const assetPool = {
    dispose: t.mock.fn(),
    async prepare(type, bytes, signal) {
      const value = type === 'json' ? JSON.parse(new TextDecoder().decode(bytes)) : { speed: bytes[0] }
      jobs.push({ type, value, signal })
      return value
    },
  }
  async function release(json) {
    const source = new TextEncoder().encode(json)
    const { plan, blobs } = await compile([
      game.feature(
        Car,
        Asset({ id: 'config', type: 'json', source }),
        Asset({ id: 'original', source }),
        Asset({ id: 'model', type: 'vehicle.v1', source: Uint8Array.of(7) }),
      ),
    ])
    return { plan, read: (hash) => blobs.get(hash) }
  }
  const content = await game.connect(
    world,
    await release('{"name":"one"}'),
    {
      car({ prepared, json, bytes }) {
        assert.equal(prepared('config'), json('config'))
        assert.equal(prepared('original'), bytes('original'))
        return { config: json('config'), model: prepared('model') }
      },
    },
    { assetPool },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
    assert.equal(assetPool.dispose.mock.callCount(), 0)
    assert.ok(jobs.every((job) => job.signal.aborted))
  })
  assert.deepEqual(jobs, [])
  world.add(Needs(Car))
  await content.ready()
  assert.equal(jobs.length, 2)
  assert.equal(world.has(Car), false)
  content.nextHeat()
  const current = world.get(Car)
  assert.equal(current.config, jobs.find((job) => job.type === 'json').value)
  assert.equal(current.model, jobs.find((job) => job.type === 'vehicle.v1').value)
  await assert.rejects(content.update(await release('{broken')), SyntaxError)
  content.nextHeat()
  assert.equal(world.get(Car), current)
  await content.update(await release('{"name":"two"}'))
  assert.equal(world.get(Car), current)
  content.nextHeat()
  assert.equal(world.get(Car).config.name, 'two')
  assert.equal(world.get(Car).model, current.model)
  assert.equal(jobs.filter((job) => job.type === 'vehicle.v1').length, 1)
})

test('Koota can replace a pending processor within the same one-object budget', async (t) => {
  const Car = trait(required())
  const game = defineStream({ car: Car })
  const world = createWorld()
  const started = Promise.withResolvers()
  const late = Promise.withResolvers()
  async function release(byte) {
    const model = Asset({ id: 'model', type: 'vehicle.v1', source: Uint8Array.of(byte) })
    const { plan, blobs } = await compile([game.feature(Car, model)])
    return { plan, read: (hash) => blobs.get(hash) }
  }
  const assetPool = {
    async prepare(_, bytes, signal) {
      if (bytes[0] === 1) {
        started.resolve(signal)
        await late.promise
      }
      return { speed: bytes[0] }
    },
  }
  const content = await game.connect(
    world,
    await release(1),
    { car: ({ prepared }) => prepared('model') },
    { assetPool, maxBytes: 1 },
  )
  t.after(async () => {
    late.resolve()
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(Car))
  const old = content.ready()
  const signal = await started.promise
  await content.update(await release(2))
  assert.ok(signal.aborted)
  content.nextHeat()
  assert.equal(world.get(Car).speed, 2)
  late.resolve()
  await old
  await turn()
  assert.deepEqual(content.nextHeat(), [])
  assert.equal(world.get(Car).speed, 2)
})
