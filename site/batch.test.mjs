import assert from 'node:assert/strict'
import test from 'node:test'
import { DeferredUpdate, LiveUpdate } from '@automata-pinata/stream'
import { createBatch } from './batch.mjs'
import { compileBatch } from './compile-batch.mjs'

const releases = await compileBatch()
async function open(t) {
  const batch = await createBatch(releases)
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
  assert.deepEqual(batch.commit(LiveUpdate).map((change) => change.key), ['Labels'])
  assert.deepEqual(batch.state(), { ...staged, labels: 2 })
  assert.deepEqual(batch.commit(DeferredUpdate), [])
  const held = { ...staged, labels: 2, vetoed: true }
  assert.deepEqual(batch.state(), held)
  batch.finish()
  assert.deepEqual(batch.state(), { ...held, busy: false })
  assert.deepEqual(batch.commit(DeferredUpdate).map((change) => change.key), ['Rules'])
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
