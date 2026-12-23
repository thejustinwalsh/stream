import assert from 'node:assert/strict'
import test from 'node:test'
import { createWorld } from 'koota/isolated'
import {
  createTraitLibrary,
  defineStream,
  f32,
  required,
  trait,
  traitDefinition,
  u16,
} from '@automata-pinata/stream'

test('separate bundles join an existing Koota query through one application library', () => {
  const game = defineStream({ Pilot: trait() }, { scope: 'race' })
  const library = createTraitLibrary(game.traits)
  const pilot = traitDefinition('race.Pilot', trait())
  const pose = traitDefinition('race.Pose', trait({ active: true, speed: f32(0), rank: u16(5), name: '' }))
  assert.deepEqual(pose, {
    id: 'race.Pose',
    schema: { active: true, name: '', rank: { type: 'u16', value: 5 }, speed: { type: 'f32', value: 0 } },
  })
  const first = library.resolve(JSON.parse(JSON.stringify([pilot, pose])))
  assert.equal(first['race.Pilot'], game.Pilot)
  assert.ok(Object.isFrozen(first))
  const Pose = first['race.Pose']
  const world = createWorld()
  try {
    const pilots = world.query(game.Pilot, Pose)
    const entity = world.spawn(first['race.Pilot'], Pose)
    assert.deepEqual(world.get(entity, Pose), { active: true, name: '', rank: 5, speed: 0 })
    assert.deepEqual(pilots.toArray(), [entity])
    world.destroy(entity)
    library.resolve([])
    const next = traitDefinition('race.Pose', trait({ rank: u16(5), name: '', speed: f32(0), active: true }))
    const second = library.resolve([next, pilot, pose])
    assert.equal(second['race.Pose'], Pose)
    assert.notEqual(createTraitLibrary().resolve([pose])['race.Pose'], Pose)
    const replacement = world.spawn(second['race.Pilot'], second['race.Pose']({ speed: 15 }))
    assert.deepEqual(pilots.toArray(), [replacement])
    assert.equal(world.get(replacement, Pose).speed, 15)
  } finally {
    world.destroy()
  }
})

test('an incompatible definition rolls back the entire batch and preserves old bindings', () => {
  const library = createTraitLibrary()
  const race = { id: 'Race', schema: { laps: 3 } }
  const { Race } = library.resolve([race])
  race.schema.laps = 1
  for (const schema of [{}, { laps: 1 }, { laps: '3' }, { laps: { type: 'u8', value: 3 } }]) {
    assert.throws(
      () =>
        library.resolve([
          { id: 'Pending', schema: {} },
          { id: 'Race', schema },
        ]),
      /Incompatible Stream trait Race/,
    )
  }
  assert.equal(library.resolve([{ id: 'Race', schema: { laps: 3 } }]).Race, Race)
  const pending = { id: 'Pending', schema: { name: '' } }
  assert.throws(() => library.resolve([pending, { id: 'Pending', schema: {} }]), /Incompatible/)
  const Pending = trait({ name: '' })
  assert.equal(library.bind({ Pending }).Pending, Pending)
  assert.equal(library.resolve([pending]).Pending, Pending)
  assert.throws(() => library.bind({ Alias: Pending }), /Conflicting host/)
  assert.throws(() => library.bind({ Pending: trait({ name: '' }) }), /Conflicting host/)
})

test('wire schemas are plain field defaults, with no callbacks or runtime Koota IDs', () => {
  let invoked = false
  const library = createTraitLibrary()
  for (const row of [
    { id: 1, schema: {} },
    { id: 'constructor', schema: {} },
    { id: 'A', schema: {}, ignored: true },
    { id: 'A', schema: null },
    { id: 'A', schema: JSON.parse('{"__proto__": 1}') },
    { id: 'A', schema: { x: Number.NaN } },
    { id: 'A', schema: { x: -0 } },
    { id: 'A', schema: { x: { type: 'constructor', value: 0 } } },
    { id: 'A', schema: { x: { type: 'i8', value: Infinity } } },
    { id: 'A', schema: { x: { type: 'u16', value: 1, shared: true } } },
    { id: 'A', schema: { x: () => 1 } },
    {
      id: 'A',
      schema: {
        get x() {
          invoked = true
          return 0
        },
      },
    },
    { id: 'A', schema: [] },
  ])
    assert.throws(() => library.resolve([row]), /Stream/)
  assert.equal(invoked, false)
  assert.throws(() => library.bind({ A: trait(required()) }), /Stream/)
  assert.throws(() => traitDefinition('A', trait({ x: required() })), /Stream/)
  assert.throws(() => traitDefinition('A', trait({ x: f32.shared(0) })), /Stream/)
})

test('typed defaults require a finite value in range before the batch can bind', () => {
  const library = createTraitLibrary()
  for (const [type, min, max] of [
    ['u8', 0, 255],
    ['u16', 0, 65535],
    ['u32', 0, 4294967295],
    ['i8', -128, 127],
    ['i16', -32768, 32767],
    ['i32', -2147483648, 2147483647],
    ['f16', -65504, 65504],
  ]) {
    const spec = (value) => ({ id: type, schema: { x: { type, value } } })
    for (const value of [min - 1, max + 1])
      assert.throws(() => library.resolve([spec(value)]), /out of range/)
    assert.deepEqual(traitDefinition(type, library.resolve([spec(max)])[type]), spec(max))
  }
  assert.throws(() => traitDefinition('A', trait({ x: f32(1e39) })), /Unsupported Stream trait default/)
  assert.throws(
    () => library.resolve([{ id: 'A', schema: { x: { type: 'f32', value: 1e39 } } }]),
    /out of range/,
  )
  assert.equal(traitDefinition('A', trait({ x: f32(0.1) })).schema.x.value, Math.fround(0.1))
})
