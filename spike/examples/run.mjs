// From the SDK root, run node spike/examples/run.mjs [scrolling-build-directory]
import assert from 'node:assert/strict'
import { compile, merge, snapshot } from '../index.mjs'
import { chartHost } from './host.mjs'
import { compileGraph, declarationsFrom } from '../compiler.mjs'

async function offlineAuthors() {
  const scrolling = declarationsFrom(new URL('./scrolling.mjs', import.meta.url))
  const { scroll, damping, chart, data, highlight } = Object.fromEntries(scrolling.map((row) => [row.id, row]))
  const blobs = new Map()
  const a = await snapshot([data, scroll], blobs)
  const b = await snapshot([chart, damping, highlight], blobs)
  const { plan } = merge([a, b])
  assert.deepEqual(plan, merge([b, a]).plan)
  assert.deepEqual(plan, (await compile(scrolling)).plan)
  console.log('Both import orders produced', plan.revision)
  return { plan, read: (hash) => blobs.get(hash) }
}

const next = process.argv[2]
  ? await (await import('../cli.mjs')).openRelease(process.argv[2])
  : await offlineAuthors()
const initial = await compileGraph(new URL('./basic.mjs', import.meta.url))
const host = await chartHost({ plan: initial.plan, read: (hash) => initial.blobs.get(hash) })
const rows = []
const record = (event) => rows.push({ event, ...host.sample() })
try {
  host.addPanel()
  host.refresh()
  record('Initial chart')

  // Corrupt one incoming response without touching the stored bytes.
  const dataGroup = next.plan.groups.find((g) => g.id === 'data')
  const axis = dataGroup.assets.find((a) => a.id === 'axis')
  const damaged = {
    plan: next.plan,
    read: (hash, options) =>
      hash === axis.hash ? new Uint8Array(axis.size) : next.read(hash, options),
  }
  await assert.rejects(host.update(damaged), /verification/)
  await host.settled()
  host.nextFrame()
  record('Bad axis, valid highlight')
  host.addPanel()
  record('Add a second panel')

  await host.update(next)
  host.nextFrame()
  record('Repaired data ready')
  host.refresh()
  record('Refresh chart')
  console.table(rows)
} finally {
  await host.dispose()
}
