import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTree, buildTree, encodeRelease, openSystems } from '@automata-pinata/stream'
import { compileSystems } from './systems.mjs'

test('a room can authorize a prepared program, and partial updates leave its current steps intact', async (t) => {
  const origin = 'https://game.invalid/dlc/stream/'
  const source = new URL('../examples/effects.stream.ts', import.meta.url)
  const author = createTree()
  t.after(() => author.dispose())
  const files = new Map()
  let head
  function publish(amount, charged) {
    const { specs } = compileSystems(source, { inputs: { amount, charged }, target: 'wasm' })
    const release = encodeRelease(buildTree(author, specs), head)
    head = release.head
    for (const [key, body] of release.files) files.set(key, body)
    return 'objects/' + author.rows().find((row) => row.id === 'boost').variants[0].assets[0].hash
  }
  let missing
  const reads = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.mode, 'same-origin')
    assert.ok(url.href.startsWith(origin))
    const key = url.href.slice(origin.length)
    reads.push(key)
    if (key === 'head.json') {
      assert.equal(options.cache, 'no-store')
      return Response.json(head)
    }
    return missing === key ? new Response('', { status: 503 }) : new Response(files.get(key))
  })
  publish(3, false)
  const rules = await openSystems(origin)
  t.after(() => rules.dispose())
  const revision = await rules.prepare(['scale'])
  assert.ok(revision)
  assert.equal(reads.length, 4)
  assert.equal(rules.commit('another-room'), false)
  assert.equal(rules.step(10, 0), 10)
  assert.ok(rules.commit(revision))
  assert.equal(rules.step(10, 0), 26)
  missing = publish(4, true)
  assert.equal(await rules.prepare(['scale']), undefined)
  assert.equal(rules.commit(revision), false)
  assert.equal(rules.step(10, 0), 26)
  missing = undefined
  const next = await rules.prepare(['scale'])
  assert.ok(next && next !== revision)
  assert.equal(rules.step(10, 0), 26)
  assert.equal(rules.commit(revision), false)
  assert.ok(rules.commit(next))
  assert.equal(rules.step(10, 0), 36)
  assert.equal(await rules.prepare(['missing']), undefined)
  assert.equal(rules.step(10, 0), 36)
  assert.ok(rules.commit(await rules.prepare([])))
  assert.equal(rules.step(10, 0), 10)
  await rules.dispose()
  await assert.rejects(rules.prepare(['boost']), /Closed/)
})
