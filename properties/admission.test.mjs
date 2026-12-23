import assert from 'node:assert/strict'
import { buildTree, createTree, encodeRelease, hostMatch, joinMatch } from '@automata-pinata/stream'
import { property } from './seeds.mjs'

// Membership and readiness are independent of who downloaded the bytes first.
property(
  'the first tick requires the current roster, exact receipts and an open window',
  async ({ int, pick }, trace) => {
    const author = createTree()
    const at = 10 + int(2000)
    const end = at + 2 + int(2000)
    const speed = 10 + int(240)
    const players = Array.from({ length: 1 + int(8) }, (_, i) => ({ id: 'p' + i, capabilities: ['speed'] }))
    const { head, files } = encodeRelease(
      buildTree(author, [
        { id: 'engine', end, variants: [{ capability: 'speed', data: speed }] },
        { id: 'grid', requires: ['engine'], end: end + 20, variants: [{ capability: 'speed', data: 0 }] },
      ]),
    )
    const local = {
      contract: 'race',
      operations: { speed: ({ data, dependencies }) => dependencies.get('engine') ?? data },
      read: async (hash) => files.get('objects/' + hash),
    }
    let host, peer
    try {
      host = await hostMatch({ ...local, head, players, roots: ['grid'], round: 'cup-' + int(99), at })
      peer = await joinMatch(host.offer, local)
      const { receipt } = peer
      assert.equal(peer.get('grid'), speed)
      assert.equal(host.get('grid'), speed)
      assert.equal(host.start(at), false)
      assert.equal(host.ack('other', receipt), false)
      const roster = players.map((p) => p.id)
      const present = new Set()
      for (let step = 0; step < 24; step++) {
        const id = pick(roster)
        const action = int(5)
        trace(step + ' player ' + id + ' action ' + action)
        if (action === 0) {
          host.leave(id)
          present.delete(id)
        } else if (action < 3) {
          const stale = action === 1 ? { round: 'prior' } : { digest: 'earlier' }
          assert.equal(host.ack(id, { ...receipt, ...stale }), false)
          present.delete(id)
        } else {
          assert.equal(host.ack(id, receipt), true)
          present.add(id)
        }
        if (present.size < roster.length) assert.equal(host.start(at), false)
      }
      trace('all ready')
      for (const id of roster) assert.equal(host.ack(id, receipt), true)
      // Each type of invalidation must clear a previously valid receipt.
      for (const invalid of [{ round: 'prior' }, { digest: 'earlier' }, null]) {
        const id = pick(roster)
        if (invalid) assert.equal(host.ack(id, { ...receipt, ...invalid }), false)
        else host.leave(id)
        assert.equal(host.start(at), false)
        assert.equal(host.ack(id, receipt), true)
      }
      trace('clock boundaries')
      assert.equal(host.start(at - 1), false)
      assert.equal(host.start(end), false)
      assert.equal(host.start(pick([at, end - 1])), true)
      assert.equal(host.start(at), false)
      assert.equal(host.ack(roster[0], receipt), false)
    } finally {
      await peer?.dispose()
      await host?.dispose()
      author.dispose()
    }
  },
)
