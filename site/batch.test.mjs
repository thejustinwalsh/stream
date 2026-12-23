import assert from 'node:assert/strict'
import test from 'node:test'
import { DeferredUpdate, LiveUpdate } from '@automata-pinata/stream'
import { createBatch } from './batch.mjs'
import { compileBatch } from './compile-batch.mjs'

const releases = await compileBatch()
async function open(t, data = releases) {
  const batch = await createBatch(data)
  t.after(() => batch.dispose())
  return batch
}

test('a running batch can accept new labels and retry its rules without a second read', async (t) => {
  const batch = await open(t)
  const initial = { labels: 1, rules: 1, target: 1, busy: true, vetoed: false, reads: 1 }
  assert.deepEqual(batch.state(), initial)
  await batch.stage()
  const staged = { ...initial, target: 2, reads: 2 }
  assert.deepEqual(batch.state(), staged)
  assert.deepEqual(
    batch.commit(LiveUpdate).map((change) => change.key),
    ['Labels'],
  )
  assert.deepEqual(batch.state(), { ...staged, labels: 2 })
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  const held = { ...staged, labels: 2, vetoed: true }
  assert.deepEqual(batch.state(), held)
  batch.finish()
  assert.deepEqual(batch.state(), { ...held, busy: false })
  assert.deepEqual(
    batch.commit(DeferredUpdate).map((change) => change.key),
    ['Rules'],
  )
  assert.deepEqual(batch.state(), { ...staged, labels: 2, rules: 2, busy: false })
})

test('the host can finish early and commit rules before labels', async (t) => {
  const batch = await open(t)
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  assert.equal(batch.state().vetoed, false)
  batch.finish()
  await batch.stage()
  await batch.stage()
  batch.commit(DeferredUpdate)
  assert.deepEqual(batch.state(), { labels: 1, rules: 2, target: 2, busy: false, vetoed: false, reads: 2 })
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  batch.commit(LiveUpdate)
  assert.equal(batch.state().labels, 2)
  assert.equal(batch.state().reads, 2)
})

test('a new title can appear mid-race while every place scores under the same rules', async (t) => {
  const batch = await open(t)
  const first = { title: 'Race results', points: [10, 8, 6], awarded: [10], round: 1 }
  assert.deepEqual(batch.scoreboard(), first)
  await batch.stage()
  assert.deepEqual(batch.scoreboard(), first)
  batch.commit(LiveUpdate)
  batch.commit(DeferredUpdate)
  const renamed = { ...first, title: 'Night Cup' }
  assert.deepEqual(batch.scoreboard(), renamed)

  batch.finish()
  const finished = { ...renamed, awarded: [10, 8, 6] }
  assert.deepEqual(batch.scoreboard(), finished)
  batch.commit(DeferredUpdate)
  batch.finish()
  const points = [20, 16, 12]
  assert.deepEqual(batch.scoreboard(), { ...finished, points })

  batch.startNext()
  batch.startNext()
  assert.equal(batch.state().busy, true)
  const second = { title: 'Night Cup', points, awarded: [20], round: 2 }
  assert.deepEqual(batch.scoreboard(), second)
  batch.finish()
  assert.deepEqual(batch.scoreboard(), { ...second, awarded: [20, 16, 12] })
  assert.equal(batch.state().reads, 2)
})

test('starting another race before a rules commit closes the scoring boundary again', async (t) => {
  const batch = await open(t)
  await batch.stage()
  batch.finish()
  batch.startNext()
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  batch.finish()
  assert.deepEqual(batch.scoreboard().awarded, [10, 8, 6])
  batch.commit(DeferredUpdate)
  batch.startNext()
  assert.deepEqual(batch.scoreboard(), {
    title: 'Race results',
    points: [20, 16, 12],
    awarded: [20],
    round: 3,
  })
})

test('the shared release file supplies the title and scores even with the same version numbers', async (t) => {
  const data = await compileBatch([
    { version: 1, title: 'Open', points: [7, 5, 3] },
    { version: 2, title: 'Final', points: [9, 6, 2] },
  ])
  const batch = await open(t, data)
  const snapshot = batch.scoreboard()
  snapshot.awarded[0] = 0
  snapshot.points[1] = 0
  batch.finish()
  assert.deepEqual(batch.scoreboard(), { title: 'Open', points: [7, 5, 3], awarded: [7, 5, 3], round: 1 })
  await batch.stage()
  batch.commit(DeferredUpdate)
  batch.commit(LiveUpdate)
  batch.startNext()
  batch.finish()
  assert.deepEqual(batch.scoreboard(), { title: 'Final', points: [9, 6, 2], awarded: [9, 6, 2], round: 2 })
  assert.equal(batch.state().reads, 2)
})

test('neither feature accepts a release whose shared file fails verification', async (t) => {
  const data = structuredClone(releases)
  const [race] = Object.values(data[1].objects)
  race[0] ^= 1
  const batch = await open(t, data)
  await assert.rejects(batch.stage(), /verification/)
  batch.finish()
  assert.deepEqual(batch.commit(LiveUpdate), [])
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  assert.deepEqual(batch.scoreboard(), {
    title: 'Race results',
    points: [10, 8, 6],
    awarded: [10, 8, 6],
    round: 1,
  })
})
