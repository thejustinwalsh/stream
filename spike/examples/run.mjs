// From the SDK root, run node spike/examples/run.mjs [winter-build-directory]
import assert from 'node:assert/strict'
import { compile, game, merge, snapshot } from '../index.mjs'
import { raceHost } from './host.mjs'
import { compileGraph, declarationsFrom } from '../compiler.mjs'

async function offlineAuthors() {
  const winter = declarationsFrom(new URL('./winter.mjs', import.meta.url))
  const { boost, ice, race, road, snow } = Object.fromEntries(winter.map((row) => [row.id, row]))
  const blobs = new Map()
  const a = await snapshot(game(road, boost), blobs)
  const b = await snapshot(game(race, ice, snow), blobs)
  const { plan } = merge([a, b])
  assert.deepEqual(plan, merge([b, a]).plan)
  assert.deepEqual(plan, (await compile(winter)).plan)
  console.log('Both import orders produced', plan.revision)
  return { plan, read: (hash) => blobs.get(hash) }
}

const next = process.argv[2]
  ? await (await import('../cli.mjs')).openRelease(process.argv[2])
  : await offlineAuthors()
const initial = await compileGraph(new URL('./summer.mjs', import.meta.url))
const host = await raceHost({ plan: initial.plan, read: (hash) => initial.blobs.get(hash) })
const rows = []
const record = (event) => rows.push({ event, ...host.sample() })
try {
  host.join()
  host.nextHeat()
  record('Summer starts')

  // Corrupt one incoming response without touching the stored bytes.
  const roadGroup = next.plan.groups.find((g) => g.id === 'road')
  const collider = roadGroup.assets.find((a) => a.id === 'collider')
  const damaged = {
    plan: next.plan,
    read: (hash, options) =>
      hash === collider.hash ? new Uint8Array(collider.size) : next.read(hash, options),
  }
  await assert.rejects(host.update(damaged), /verification/)
  await host.settled()
  host.nextFrame()
  record('Bad collider, good snow')
  host.join()
  record('Another player joins')

  await host.update(next)
  host.nextFrame()
  record('Winter ready, heat still running')
  host.nextHeat()
  record('Next heat starts')
  console.table(rows)
} finally {
  await host.dispose()
}
