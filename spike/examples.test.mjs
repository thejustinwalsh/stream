import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, game, merge, snapshot } from './index.mjs'
import { raceHost } from './examples/host.mjs'
import summer from './examples/summer.mjs'
import winter, { boost, ice, race, road, snow } from './examples/winter.mjs'

function source({ plan, blobs }) {
  return { plan, read: (hash) => blobs.get(hash) }
}

const a = source(await compile(summer))
const b = source(await compile(winter))
const sunny = { deck: 0, collider: 0, speed: 1500, trails: 0 }
const icy = { deck: -10, collider: -10, speed: 1417, trails: 0 }

function intercept(id, replace) {
  const file = b.plan.groups.flatMap((g) => g.assets).find((asset) => asset.id === id)
  return { plan: b.plan, read: (hash) => (hash === file.hash ? replace(b.read(hash)) : b.read(hash)) }
}

test('two offline authors and the clean build produce the same winter release', async () => {
  const left = await snapshot(game(road, boost))
  const right = await snapshot(game(race, ice, snow))
  assert.deepEqual(merge([left, right]).plan, b.plan)
  assert.deepEqual(merge([right, left]).plan, b.plan)
})

test('invalid road cannot split the heat, frame effects cover existing and future pilots', async (t) => {
  const host = await raceHost(a)
  t.after(() => host.dispose())
  const pilot = host.join()
  host.nextHeat()
  await assert.rejects(
    host.update(intercept('collider', (bytes) => new Uint8Array(bytes.length))),
    /verification/,
  )
  await host.settled()
  assert.deepEqual(host.sample(), sunny)
  host.nextFrame()
  assert.equal(host.trail(pilot), '#d5f5ff')
  assert.equal(host.trail(host.join()), '#d5f5ff')
  host.nextHeat()
  assert.deepEqual(host.sample(), { ...sunny, trails: 2 })
  await assert.rejects(host.update(intercept('deck', () => undefined)), /verification/)
  host.nextHeat()
  assert.deepEqual(host.sample(), { ...sunny, trails: 2 })
  await host.update(b)
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...sunny, trails: 2 })
  host.nextHeat()
  assert.deepEqual(host.sample(), { ...icy, trails: 2 })
  await host.update(a)
  host.nextFrame()
  assert.deepEqual(host.sample(), icy)
  host.nextHeat()
  assert.deepEqual(host.sample(), sunny)
})

test('a missing optional texture cannot delay the heat or alter its speed', async (t) => {
  const errors = []
  const host = await raceHost(a, (error, key) => errors.push([error, key]))
  t.after(() => host.dispose())
  host.join()
  host.nextHeat()
  await host.update(intercept('flake', () => undefined))
  await host.settled()
  assert.equal(errors.length, 1)
  assert.equal(errors[0][1], 'snow')
  assert.match(errors[0][0].message, /verification/)
  host.nextFrame()
  host.nextHeat()
  assert.deepEqual(host.sample(), icy)
  await host.update(b)
  await host.settled()
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...icy, trails: 1 })
})

test('a late optional response joins the running heat on a later frame', async (t) => {
  const host = await raceHost(a)
  t.after(() => host.dispose())
  host.join()
  host.nextHeat()
  const gate = Promise.withResolvers()
  await host.update(
    intercept('flake', async (bytes) => {
      await gate.promise
      return bytes
    }),
  )
  host.nextHeat()
  host.nextFrame()
  assert.deepEqual(host.sample(), icy)
  gate.resolve()
  await host.settled()
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...icy, trails: 1 })
})
