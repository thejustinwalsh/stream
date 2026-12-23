import assert from 'node:assert/strict'
import test from 'node:test'
import { graphFromRows } from '../devtools/graph.mjs'
import { compareBuilds, inventory } from '../devtools/inventory.mjs'

const art = { id: 'art', hash: 'a'.repeat(64), size: 20, url: 'https://private.invalid' }
const cue = { id: 'cue', hash: 'b'.repeat(64), size: 10, type: 'json' }
const variant = (assets, capability = 'base') => ({ capability, assets, data: { private: 'payload' } })
const row = (id, assets, options) => ({
  id,
  parent: null,
  available: true,
  requires: [],
  variants: [variant(assets)],
  ...options,
})
function build(rows, options) {
  const graph = graphFromRows(rows, options)
  return { graph, inventory: inventory(rows, graph) }
}

test('declared objects include fallback, scheduled and blocked references while selection follows the graph', () => {
  const rows = [
    row('sky', [], { variants: [variant([cue], 'future'), variant([art])] }),
    row('road', [{ ...art, id: 'image', type: 'bitmap' }]),
    row('sound', [cue], { start: 10 }),
    row('disabled', [cue], { available: false }),
  ]
  const original = structuredClone(rows)
  const report = build(rows, { capabilities: ['base'] }).inventory
  assert.deepEqual(report, {
    files: [
      {
        hash: art.hash,
        size: 20,
        types: ['bitmap', 'bytes'],
        features: ['road', 'sky'],
        ids: ['art', 'image'],
        selected: true,
      },
      {
        hash: cue.hash,
        size: 10,
        types: ['json'],
        features: ['disabled', 'sky', 'sound'],
        ids: ['cue'],
        selected: false,
      },
    ],
    references: 5,
    bytes: 30,
    selectedBytes: 20,
  })
  assert.deepEqual(rows, original)
  assert.equal(build(rows, { now: 10, capabilities: ['base'] }).inventory.selectedBytes, 30)
  assert.deepEqual(build(rows.toReversed(), { capabilities: ['base'] }).inventory, report)
})

test('invalid rows and unchecked fields do not enter the inventory', () => {
  const { inventory } = build([
    row('valid', [art]),
    row('https://private.invalid', [cue]),
    row('blocked', [{ ...cue, id: '../private' }], { available: false }),
    row('broken', [{ ...cue, hash: 'bad' }]),
  ])
  assert.equal(inventory.references, 1)
  assert.equal(inventory.files.length, 1)
  assert.deepEqual(inventory.files[0].features, ['valid'])
  assert.doesNotMatch(JSON.stringify(inventory), /private|payload|url|https:/)
})

test('a hash must have one size and byte totals must stay representable', () => {
  assert.throws(() => build([row('sky', [art]), row('road', [{ ...art, size: 21 }])]), /Conflicting sizes/)
  assert.throws(() => build([row('sky', [{ ...art, size: Number.MAX_SAFE_INTEGER }, cue])]), /safe byte/)
})

test('compare revisions and blocked declarations, counting only hashes exclusive to each build', () => {
  const next = { ...cue, hash: 'c'.repeat(64), size: 45 }
  const live = build([
    row('retired', [art, cue]),
    row('world', [cue]),
    row('road', [], { parent: 'world' }),
    row('sound', [cue], { start: 10 }),
    row('sky', [art]),
  ])
  const canary = build([
    row('sky', [art]),
    row('new', [art, next]),
    row('sound', [next], { start: 10 }),
    row('world', [next]),
    row('road', [], { parent: 'world' }),
  ])
  assert.deepEqual(compareBuilds(live, canary), {
    added: ['new'],
    removed: ['retired'],
    changed: ['road', 'sound', 'world'],
    addedBytes: 45,
    removedBytes: 10,
  })
})

test('missing placeholders do not conceal removed or newly supplied prerequisites', () => {
  const race = row('race', [], { requires: ['road', 'sky'] })
  const live = build([race, row('road', [art])])
  const canary = build([race, row('sky', [art])])
  assert.deepEqual(compareBuilds(live, canary), {
    added: ['sky'],
    removed: ['road'],
    changed: [],
    addedBytes: 0,
    removedBytes: 0,
  })
  const complete = build([race, row('road', [art]), row('sky', [art])])
  assert.deepEqual(compareBuilds(live, complete).changed, ['race'])
})
