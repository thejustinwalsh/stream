// Run with Node 26 after building @automata-pinata/stream.
import assert from 'node:assert/strict'
import { f32, stream, trait } from '@automata-pinata/stream'
import { createWorld } from 'koota/isolated'

const Pilot = trait()
const Position = trait({ x: f32(0) })
const Release = trait({ key: '', revision: '' })
const world = createWorld()
const pilot = world.spawn(Pilot, Position)
const head = world.spawn(Release)
const pilots = world.query(Pilot, Position)

// The approved release provides each proxy and its footprint along the flight path.
const roads = new Map([
  ['A', { proxy: 'Vector Ascent', min: -40, max: 40 }],
  ['C', { proxy: 'Ember Crown', min: 20, max: 100 }],
])
function road(revision: string) {
  const deck = roads.get(revision)
  if (!deck) throw new Error(`Unknown road ${revision}`)
  return deck
}
function occupied({ min, max }: ReturnType<typeof road>) {
  let inside = false
  pilots.each(({ x }) => {
    if (x >= min && x <= max) inside = true
  })
  return inside
}

const resources = await stream({ prepare: road })
const flight = resources.view({
  canSwap: (_, current, next) => !occupied(current) && (next === undefined || !occupied(next)),
})

// Keep just the placement key across events. The game commits before physics.
let placement: string | undefined
let ready = Promise.resolve(false)
const stopChanges = world.onChange(head, Release, () => {
  const release = world.get(head, Release)
  if (!release) return
  if (placement !== undefined && placement !== release.key) flight.remove(placement)
  placement = release.key
  ready = flight.prepare(placement, release.revision)
})
const stopRemovals = world.onRemove(head, Release, () => {
  if (placement !== undefined) flight.remove(placement)
  placement = undefined
})
try {
  const key = 'relay-west'
  world.set(head, Release, { key, revision: 'A' })
  assert(await ready)
  flight.commit()
  assert.equal(flight.get(key)?.proxy, 'Vector Ascent')

  world.set(head, Release, { key, revision: 'C' })
  assert(await ready)
  assert.equal(flight.commit().length, 0) // Pilot occupies A.
  world.destroy(pilot)
  const replacement = world.spawn(Pilot, Position({ x: 60 }))
  assert.equal(flight.commit().length, 0) // New pilot occupies C’s landing zone.
  assert.equal(flight.revision(key), 'A')

  world.set(replacement, Position, { x: 120 })
  assert.deepEqual(flight.commit(), [{ key, from: 'A', to: 'C' }])
  assert.equal(flight.get(key)?.proxy, 'Ember Crown')

  world.set(head, Release, { key: 'relay-east', revision: 'C' })
  assert(await ready)
  flight.commit()
  assert.equal(flight.get(key), undefined)
  assert.equal(flight.revision('relay-east'), 'C')
  world.destroy(head)
  assert.deepEqual(flight.commit(), [{ key: 'relay-east', from: 'C', to: null }])
  assert.equal(flight.get('relay-east'), undefined)
  console.log('Vector Ascent → Ember Crown after both roads cleared, then withdrawn')
} finally {
  stopChanges()
  stopRemovals()
  flight.dispose()
  await resources.dispose()
  world.destroy()
}
