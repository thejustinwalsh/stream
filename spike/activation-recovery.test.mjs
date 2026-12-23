import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { createWorld } from 'koota/isolated'
import { Alongside, Asset, Needs, On, defineStream, required, trait } from '@automata-pinata/stream'
import { compile } from './index.mjs'

async function scene(t) {
  const first = trait(required())
  const second = trait(required())
  const game = defineStream({ first, second })
  const world = createWorld()
  const failures = []
  const borrowers = new Map()
  const gates = new Map()
  const image = (width) => Asset({ id: 'image', source: Uint8Array.of(width), type: 'image' })
  async function release(n) {
    const { plan, blobs } = await compile([game.feature(first, image(n)), game.feature(second, image(n + 1))])
    return { plan, read: (hash) => blobs.get(hash) }
  }
  const decode = ({ prepared }) => prepared('image')
  const content = await game.connect(
    world,
    await release(1),
    { first: decode, second: decode },
    {
      canActivate: (type) => gates.get(type)?.() ?? true,
      onFailure: (entry) => failures.push(entry),
      assetPool: {
        async prepare(_, [width], signal) {
          borrowers.set(width, signal)
          return {
            get width() {
              return signal.aborted ? 0 : width
            },
          }
        },
      },
    },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
    assert.ok([...borrowers.values()].every((signal) => signal.aborted))
  })
  world.add(Needs(first), Needs(second))
  await content.ready()
  const widths = () => [world.get(first)?.width, world.get(second)?.width]
  content.nextHeat()
  assert.deepEqual(widths(), [1, 2])
  await content.update(await release(3))
  return { gates, world, first, second, borrowers, release, content, widths, failures }
}

for (const position of ['first', 'second']) {
  test('a throwing ' + position + ' gate leaves every live trait and retirement untouched', async (t) => {
    const fixture = await scene(t)
    const { gates, borrowers, content, widths, failures } = fixture
    gates.set(fixture[position], () => {
      throw Error('gate')
    })
    assert.throws(content.nextHeat, /gate/)
    await turn()
    assert.deepEqual(widths(), [1, 2])
    assert.ok([...borrowers.values()].every((signal) => !signal.aborted))
    assert.deepEqual(
      failures.map(({ stage, feature }) => [stage, feature]),
      [['activate', position]],
    )
    gates.clear()
    assert.equal(content.nextHeat().length, 2)
    await content.sync()
    await turn()
    assert.deepEqual(content.nextHeat(), [])
    assert.deepEqual(widths(), [3, 4])
    assert.ok(borrowers.get(1).aborted && borrowers.get(2).aborted)
  })
}

for (const after of [false, true]) {
  test(
    'publication failure ' + (after ? 'after' : 'before') + ' the write keeps both handles retryable',
    async (t) => {
      const { world, second, borrowers, content, widths, failures } = await scene(t)
      const upsert = world.upsert.bind(world)
      const write = t.mock.method(world, 'upsert', (type, data) => {
        if (type !== second || after) upsert(type, data)
        if (type === second) throw Error('publication')
      })
      assert.throws(content.nextHeat, /publication/)
      await turn()
      assert.deepEqual(widths(), [3, after ? 4 : 2])
      assert.ok(!borrowers.get(2).aborted && !borrowers.get(4).aborted)
      assert.deepEqual(
        failures.map(({ stage, feature }) => [stage, feature]),
        [['runtime', 'second']],
      )
      write.mock.restore()
      await content.sync()
      assert.deepEqual(content.nextFrame(), [])
      const changes = content.nextHeat()
      assert.deepEqual(
        changes.map(({ key }) => key),
        ['first', 'second'],
      )
      for (const { from, to } of changes) assert.ok(from && to && from !== to)
      await turn()
      assert.deepEqual(widths(), [3, 4])
      assert.ok(borrowers.get(2).aborted)
      assert.deepEqual(content.nextHeat(), [])
    },
  )
}

test('a newer release supersedes a partially published handle without closing it early', async (t) => {
  const { world, second, borrowers, content, widths, release } = await scene(t)
  const upsert = world.upsert.bind(world)
  const write = t.mock.method(world, 'upsert', (type, data) => {
    upsert(type, data)
    if (type === second) throw Error('observer')
  })
  assert.throws(content.nextHeat, /observer/)
  write.mock.restore()
  await content.update(await release(5))
  await turn()
  assert.deepEqual(widths(), [3, 4])
  content.nextHeat()
  await turn()
  assert.deepEqual(widths(), [5, 6])
  for (const width of [1, 2, 3, 4]) assert.ok(borrowers.get(width).aborted)
})

test('a failed withdrawal retries removal before retiring the world handle', async (t) => {
  const { world, first, borrowers, content, widths } = await scene(t)
  world.remove(Needs(first))
  const remove = t.mock.method(world, 'remove', () => {
    throw Error('withdraw')
  })
  assert.throws(content.nextHeat, /withdraw/)
  await turn()
  assert.equal(widths()[0], 1)
  remove.mock.restore()
  content.nextHeat()
  await turn()
  assert.deepEqual(widths(), [undefined, 4])
  assert.ok(borrowers.get(1).aborted)
})

for (const action of ['withdraw', 'dispose']) {
  test('a throwing Koota observer keeps the installed lease until a successful ' + action, async (t) => {
    const { world, first, borrowers, content, widths } = await scene(t)
    const stop = world.onRemove(first, () => {
      throw Error('observer')
    })
    if (action === 'withdraw') {
      world.remove(Needs(first))
      await content.ready()
      assert.throws(content.nextHeat, /observer/)
    } else await assert.rejects(content.dispose(), /observer/)
    await turn()
    assert.equal(world.has(first), true)
    assert.equal(widths()[0], 1)
    assert.equal(borrowers.get(1).aborted, false)
    stop()
    if (action === 'withdraw') content.nextHeat()
    else await content.dispose()
    await turn()
    assert.equal(world.has(first), false)
    assert.equal(borrowers.get(1).aborted, true)
  })
}

test('a synchronous listener can remove its own demand without closing the newly published image', async (t) => {
  const image = trait(required())
  const game = defineStream({ image })
  const world = createWorld()
  const file = Asset({ id: 'icon', source: Uint8Array.of(6), type: 'image' })
  const { plan, blobs } = await compile([game.feature(image, file)])
  let borrow
  const content = await game.connect(
    world,
    { plan, read: (hash) => blobs.get(hash) },
    { image: ({ prepared }) => prepared('icon') },
    {
      assetPool: {
        async prepare(_, [width], signal) {
          borrow = signal
          return {
            get width() {
              return signal.aborted ? 0 : width
            },
          }
        },
      },
    },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.onAdd(image, () => world.remove(Needs(image)))
  world.add(Needs(image))
  await content.ready()
  content.nextHeat()
  await content.ready()
  await turn()
  assert.equal(world.get(image).width, 6)
  assert.equal(content.nextHeat().length, 1)
  await turn()
  assert.equal(world.has(image), false)
  assert.ok(borrow.aborted)
})

test('retrying an interrupted effect seed detaches partial listeners and removes only owned traits', async (t) => {
  const race = trait(),
    pilot = trait(),
    glow = trait()
  const game = defineStream({ race, pilot, glow })
  const world = createWorld()
  const { plan } = await compile([game.feature(race), game.feature(glow, Alongside(race), On(pilot))])
  const content = await game.connect(world, { plan, read: assert.fail })
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  const external = world.spawn(pilot, glow)
  const first = world.spawn(pilot)
  const second = world.spawn(pilot)
  world.add(Needs(race))
  await content.settled()
  const add = world.add.bind(world)
  const faulty = t.mock.method(world, 'add', (...args) => {
    add(...args)
    if (args[0] === second) throw Error('seed')
  })
  assert.throws(content.nextFrame, /seed/)
  faulty.mock.restore()
  content.nextFrame()
  assert.ok(world.has(first, glow) && world.has(second, glow))
  world.remove(Needs(race))
  content.nextFrame()
  assert.ok(world.has(external, glow))
  assert.ok(!world.has(first, glow) && !world.has(second, glow))
  assert.ok(!world.has(world.spawn(pilot), glow))
})
