import assert from 'node:assert/strict'
import test from 'node:test'
import { createPrint } from './runtime.mjs'

async function open(t) {
  const print = await createPrint()
  t.after(() => print.dispose())
  return print
}

test('the graph describes two actual objects required by a single print', async (t) => {
  const demo = await open(t)
  const { live, candidate, phase, graph, assets } = demo.state()
  assert.deepEqual(live, { revision: 'A', palette: 'cobalt', pattern: 'arcs' })
  assert.equal(candidate, null)
  assert.equal(phase, 'live')
  assert.deepEqual(graph.nodes.find((node) => node.id === 'print').requires, ['palette', 'pattern'])
  for (const [id, { hash, size, status }] of Object.entries(assets)) {
    const bytes = new TextEncoder().encode(JSON.stringify({ [id]: live[id] }))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    assert.equal(hash, new Uint8Array(digest).toHex())
    assert.equal(size, bytes.length)
    assert.equal(status, 'verified')
  }
  assert.notEqual(assets.palette.hash, assets.pattern.hash)
  assert.equal(demo.commit(), false)
})

test('delivering the second asset prepares both edits but only commit updates the live print', async (t) => {
  const demo = await open(t)
  const first = demo.state().live
  await demo.stage({ palette: 'rust', pattern: 'lines' }, { hold: 'pattern' })
  const waiting = demo.state()
  assert.equal(waiting.phase, 'waiting')
  assert.equal(waiting.assets.palette.status, 'delivered')
  assert.equal(waiting.assets.pattern.status, 'held')
  assert.equal(demo.commit(), false)
  assert.equal(demo.state().live, first)

  await demo.release()
  assert.equal(demo.state().phase, 'ready')
  assert.equal(demo.state().assets.pattern.status, 'verified')
  assert.equal(demo.state().live, first)
  assert.equal(demo.commit(), true)
  assert.deepEqual(demo.state().live, { revision: 'B', palette: 'rust', pattern: 'lines' })
  assert.equal(demo.state().candidate, null)
  assert.equal(demo.commit(), false)
})

test('failed verification blocks the consumer and retry recovers the very same revision', async (t) => {
  const demo = await open(t)
  const first = demo.state().live
  await demo.stage({ palette: 'sage' }, { hold: 'palette' })
  await demo.fail()
  const failed = demo.state()
  assert.equal(failed.phase, 'failed')
  assert.equal(failed.assets.palette.status, 'failed')
  assert.equal(failed.assets.pattern.status, 'cached')
  assert.equal(failed.failures[0].stage, 'verify')
  assert.equal(failed.failures[0].code, 'integrity')
  assert.equal(failed.failures[0].asset, failed.assets.palette.hash)
  assert.deepEqual(failed.blocked, [
    { id: 'palette', reason: 'delivery' },
    { id: 'print', reason: 'dependency' },
  ])
  assert.equal(demo.commit(), false)
  assert.equal(demo.state().live, first)

  await demo.retry()
  const retried = demo.state()
  assert.equal(retried.phase, 'ready')
  assert.equal(retried.graph.revision, failed.graph.revision)
  assert.deepEqual(retried.failures, [])
  assert.equal(retried.live, first)
  assert.equal(demo.commit(), true)
  assert.deepEqual(demo.state().live, failed.candidate)
})

test('a newer proposal supersedes held work and inherits omitted inputs from the live print', async (t) => {
  const demo = await open(t)
  await demo.stage({ palette: 'red', pattern: 'rings' }, { hold: 'pattern' })
  await demo.stage({ pattern: 'lines' }, { hold: 'palette' })
  const newer = demo.state()
  assert.equal(newer.phase, 'ready')
  assert.equal(newer.assets.palette.status, 'cached')
  assert.equal(newer.assets.pattern.status, 'verified')
  assert.equal(demo.commit(), true)
  assert.deepEqual(demo.state().live, { revision: 'C', palette: 'cobalt', pattern: 'lines' })

  await demo.stage({ palette: 'red' })
  assert.equal(demo.state().assets.pattern.status, 'cached')
  assert.equal(demo.commit(), true)
  assert.deepEqual(demo.state().live, { revision: 'D', palette: 'red', pattern: 'lines' })
})

test('closing a print with a held read cancels the in-flight preparation', async () => {
  const demo = await createPrint()
  await demo.stage({ pattern: 'rings' }, { hold: 'pattern' })
  await demo.dispose()
})
