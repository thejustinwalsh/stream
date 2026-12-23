import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, game, merge, snapshot } from './index.mjs'
import { compileGraph } from './compiler.mjs'
import { chartHost } from './examples/host.mjs'
import basic from './examples/basic.mjs'
import scrolling, { scroll, damping, chart, data, highlight } from './examples/scrolling.mjs'

function source({ plan, blobs }) {
  return { plan, read: (hash) => blobs.get(hash) }
}

const a = source(await compile(basic))
const b = source(await compile(scrolling))
const plain = { series: 0, axis: 0, speed: 1500, highlights: 0 }
const panning = { series: -10, axis: -10, speed: 1417, highlights: 0 }

function intercept(id, replace) {
  const file = b.plan.groups.flatMap((g) => g.assets).find((asset) => asset.id === id)
  return { plan: b.plan, read: (hash) => (hash === file.hash ? replace(b.read(hash)) : b.read(hash)) }
}

test('two offline authors and the clean build produce the same scrolling release', async () => {
  const { plan } = await compileGraph(new URL('./examples/scrolling.mjs', import.meta.url))
  assert.equal(plan.speed.keepPercent, 90)
  assert.deepEqual(plan, b.plan)
  const left = await snapshot(game(data, scroll))
  const right = await snapshot(game(chart, damping, highlight))
  assert.deepEqual(merge([left, right]).plan, b.plan)
  assert.deepEqual(merge([right, left]).plan, b.plan)
})

test('invalid data preserves the chart while highlights reach existing and future panels', async (t) => {
  const host = await chartHost(a)
  t.after(() => host.dispose())
  const panel = host.addPanel()
  host.refresh()
  await assert.rejects(
    host.update(intercept('axis', (bytes) => new Uint8Array(bytes.length))),
    /verification/,
  )
  await host.settled()
  assert.deepEqual(host.sample(), plain)
  host.nextFrame()
  assert.equal(host.color(panel), '#d5f5ff')
  assert.equal(host.color(host.addPanel()), '#d5f5ff')
  host.refresh()
  assert.deepEqual(host.sample(), { ...plain, highlights: 2 })
  await assert.rejects(host.update(intercept('series', () => undefined)), /verification/)
  host.refresh()
  assert.deepEqual(host.sample(), { ...plain, highlights: 2 })
  await host.update(b)
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...plain, highlights: 2 })
  host.refresh()
  assert.deepEqual(host.sample(), { ...panning, highlights: 2 })
  await host.update(a)
  host.nextFrame()
  assert.deepEqual(host.sample(), panning)
  host.refresh()
  assert.deepEqual(host.sample(), plain)
})

test('a missing optional highlight cannot delay a refresh or alter scroll speed', async (t) => {
  const errors = []
  const host = await chartHost(a, (error, key) => errors.push([error, key]))
  t.after(() => host.dispose())
  host.addPanel()
  host.refresh()
  await host.update(intercept('ink', () => undefined))
  await host.settled()
  assert.equal(errors.length, 1)
  assert.equal(errors[0][1], 'highlight')
  assert.match(errors[0][0].message, /verification/)
  host.nextFrame()
  host.refresh()
  assert.deepEqual(host.sample(), panning)
  await host.update(b)
  await host.settled()
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...panning, highlights: 1 })
})

test('a late optional response colors the chart on a later frame', async (t) => {
  const host = await chartHost(a)
  t.after(() => host.dispose())
  host.addPanel()
  host.refresh()
  const gate = Promise.withResolvers()
  await host.update(
    intercept('ink', async (bytes) => {
      await gate.promise
      return bytes
    }),
  )
  host.refresh()
  host.nextFrame()
  assert.deepEqual(host.sample(), panning)
  gate.resolve()
  await host.settled()
  host.nextFrame()
  assert.deepEqual(host.sample(), { ...panning, highlights: 1 })
})
