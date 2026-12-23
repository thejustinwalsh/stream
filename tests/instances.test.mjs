import assert from 'node:assert/strict'
import test from 'node:test'
import { createWorld as isolated } from 'koota/isolated'
import { createInstances, createWorld, trait } from '@automata-pinata/stream'

const Track = trait({ x: 0 })
const Owned = trait()
const place = (key = 'track', revision = 'a', x = 0) => ({
  key,
  revision,
  traits: [Track({ x }), Owned],
})

for (const make of [createWorld, isolated]) {
  test(make.name + ' installs once per key and revision at a host boundary', async (t) => {
    const world = make()
    t.after(() => world.destroy())
    const original = world.spawn(Track)
    const group = createInstances(world)
    const other = createInstances(world)
    other.replace([place()])
    const input = await Promise.resolve([place(), place('arch')])
    assert.equal(group.get('track'), undefined)
    group.replace(input)
    const first = group.get('track')
    const arch = group.get('arch')
    world.set(first, Track, { x: 14 })
    group.replace([place('arch', 'b', 35), place()])
    assert.equal(group.get('track'), first)
    assert.equal(world.get(first, Track).x, 14)
    assert.equal(world.has(arch), false)
    assert.equal(world.get(group.get('arch'), Track).x, 35)
    group.replace([place()])
    assert.equal(group.get('arch'), undefined)
    group.clear()
    group.clear()
    assert.equal(world.has(first), false)
    group.replace([place()])
    group.dispose()
    group.dispose()
    assert.throws(() => group.replace(input), /closed/)
    assert.deepEqual(world.query(Owned).toArray(), [other.get('track')])
    other.dispose()
    assert.deepEqual(world.query(Track).toArray(), [original])
  })

  test(make.name + ' never adopts another entity, even if the generation wraps', (t) => {
    const world = make()
    t.after(() => world.destroy())
    const group = createInstances(world)
    group.replace([place()])
    const saved = group.get('track')
    world.destroy(saved)
    assert.equal(group.get('track'), undefined)
    let foreign = world.spawn(Track)
    for (let i = 1; i < 256; i++) {
      world.destroy(foreign)
      foreign = world.spawn(Track)
    }
    assert.equal(foreign, saved)
    assert.equal(group.get('track'), undefined)
    group.replace([place()])
    assert.notEqual(group.get('track'), saved)
    group.dispose()
    assert.deepEqual(world.query(Track).toArray(), [foreign])
  })

  test(make.name + ' drops all handles on reset and destruction', () => {
    const world = make()
    const group = createInstances(world)
    group.replace([place()])
    world.reset()
    const next = createInstances(world)
    next.replace([place()])
    group.dispose()
    assert.equal(group.get('track'), undefined)
    assert.throws(() => group.replace([place()]), /closed/)
    assert.ok(world.has(next.get('track')))
    world.destroy()
    assert.equal(next.get('track'), undefined)
    assert.throws(() => next.replace([place()]), /closed/)
    next.dispose()
  })
}

test('bad input and deferred structural edits cannot mutate the active selection', (t) => {
  const world = isolated()
  t.after(() => world.destroy())
  const group = createInstances(world)
  group.replace([place()])
  const first = group.get('track')
  const seen = []
  world.onEntitySpawn((e) => seen.push(e))
  for (const input of [
    null,
    [place(), place()],
    [place('  ')],
    [place('a', 1)],
    [place('a', '')],
    [{ ...place(), traits: [] }],
    [{ ...place(), traits: Array(1) }],
    [{ ...place(), traits: [{}] }],
  ])
    assert.throws(() => group.replace(input), /placement|traits/)
  world.defer(() => assert.throws(() => group.replace([place('b')]), /deferred/))
  world.query(Track).each(() => assert.throws(group.dispose, /deferred/))
  assert.equal(group.get('track'), first)
  assert.deepEqual(seen, [])
})

test('a failed initializer or listener rolls back new spawns and preserves the prior revision', (t) => {
  const world = isolated()
  t.after(() => world.destroy())
  const group = createInstances(world)
  group.replace([place()])
  const first = group.get('track')
  const Broken = trait(() => {
    throw Error('initializer')
  })
  assert.throws(
    () => group.replace([place('b'), { ...place('track', 'c'), traits: [Broken] }]),
    /initializer/,
  )
  const stop = world.onAdd(Owned, () => {
    assert.equal(group.get('track'), first)
    throw Error('listener')
  })
  assert.throws(() => group.replace([place('track', 'c'), place('d')]), /listener/)
  stop()
  assert.equal(group.get('track'), first)
  assert.deepEqual(world.query(Track).toArray(), [first])
  const resume = world.onRemove(Owned, () => {
    throw Error('busy')
  })
  assert.throws(group.dispose, /busy/)
  resume()
  group.dispose()
  assert.deepEqual(world.query(Track).toArray(), [])
})
