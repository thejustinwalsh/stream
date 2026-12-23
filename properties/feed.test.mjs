import assert from 'node:assert/strict'
import { buildTree, createTree, encodeRelease, openTreeFeed } from '@automata-pinata/stream'
import { property } from './seeds.mjs'

property('a duplicated release is inert and never needs a second transfer', async ({ int }, trace) => {
  const tree = createTree()
  const files = new Map(),
    reads = []
  const feed = openTreeFeed({
    read: async (hash) => {
      reads.push(hash)
      return files.get('objects/' + hash)
    },
  })
  try {
    for (let i = 0; i < 3; i++) {
      trace('encode release ' + i)
      const release = encodeRelease(
        buildTree(tree, [{ id: 'road', variants: [{ capability: 'road', data: { i, count: int(128) } }] }]),
        feed.head,
      )
      for (const [path, bytes] of release.files) files.set(path, bytes)
      trace('install sequence ' + release.head.sequence)
      assert.equal(await feed.update(release.head), true)
      const before = reads.length
      trace('replay sequence ' + release.head.sequence)
      const duplicate = await feed.update(structuredClone(release.head)).catch((error) => error)
      assert.equal(duplicate, false)
      assert.equal(reads.length, before)
      assert.equal(feed.head.sequence, release.head.sequence)
    }
  } finally {
    feed.dispose()
    tree.dispose()
  }
})
