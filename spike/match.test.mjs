import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  createLiveRoom,
  createLivePeer,
  buildTree,
  createTree,
  encodeRelease,
  integerSteps,
} from '@automata-pinata/stream'
import { compileEffect } from './effect-compiler.mjs'

const classic = { 'add.v1': ({ data, assets }) => data + assets.get('rule')[0] }
const advanced = { ...classic, 'mul.v2': ({ data, assets }) => data * assets.get('rule')[0] }
const channel = 'ranked'
function world(id, capability, byte, patch = {}) {
  return {
    id,
    channel,
    ...patch,
    variants: [{ capability, data: 2, assets: [{ id: 'rule', bytes: Uint8Array.of(byte) }] }],
  }
}
const latest = world('new', 'mul.v2', 4)
const shared = world('shared', 'add.v1', 3)
function fixture(t, operations = classic, clientOperations = advanced) {
  const tree = createTree()
  const files = new Map(),
    reads = []
  let head
  function publish(rows) {
    const next = encodeRelease(buildTree(tree, rows), head, { bootstrap: true })
    for (const [name, bytes] of next.files) files.set(name, bytes)
    return (head = next.head)
  }
  const read = (hash) => {
    reads.push(hash)
    return files.get('objects/' + hash)
  }
  const runtime = { contract: 'world.v1', read, operations: clientOperations }
  const roster = [{ id: 'alice', capabilities: Object.keys(clientOperations) }]
  const host = createLiveRoom({
    ...runtime,
    operations,
    channel,
    latest: () => head,
    now: () => 10,
    players: roster,
  })
  const peer = createLivePeer(runtime)
  async function ready() {
    const offer = await host.propose()
    const receipt = await peer.stage(structuredClone(offer))
    assert.equal(host.ack('alice', receipt), true)
    return offer
  }
  t.after(async () => {
    await peer.dispose()
    await host.dispose()
    tree.dispose()
  })
  return { host, peer, publish, reads, ready, roster }
}

test('a server chooses a common release automatically and adopts a trusted runtime only after idle', async (t) => {
  const { host, peer, publish, ready, reads, roster } = fixture(t)
  const head = publish([latest, shared])
  const offer = await ready()
  assert.deepEqual(offer.roots, ['shared'])
  assert.deepEqual(offer.capabilities, ['add.v1'])
  assert.equal(reads.filter((hash) => hash === head.bootstrap.hash).length, 2)
  assert.equal(reads.length, 4)
  peer.tick(host.tick(1, 10))
  assert.equal(host.get('shared'), 5)
  host.upgradeWhenIdle({ contract: 'world.v1', operations: advanced })
  assert.deepEqual((await ready()).roots, ['shared'])
  assert.equal(reads.length, 4)
  peer.tick(host.tick(2, 12))
  host.finish()
  assert.deepEqual((await ready()).roots, ['shared'])
  host.setPlayers([])
  host.setPlayers(roster)
  assert.deepEqual((await ready()).roots, ['new'])
  peer.tick(host.tick(3, 14))
  assert.equal(host.get('new'), 8)
  assert.equal(host.get('shared'), undefined)
  assert.equal(host.digest, peer.digest)
  assert.equal(reads.length, 6, 'only the previously unsupported bytes were missing on each endpoint')
})

test('new bytes for the same system can stage during a race and only run at the next start', async (t) => {
  const { host, peer, publish, ready } = fixture(
    t,
    { ...classic, ...integerSteps },
    { ...advanced, ...integerSteps },
  )
  const compile = async (file) =>
    compileEffect(await readFile(new URL('../examples/' + file, import.meta.url), 'utf8'), file)
  const update = (bytes) =>
    publish([
      { ...shared, requires: ['engine'] },
      { id: 'engine', variants: [{ capability: 'step.i32.v1', data: 3, assets: [{ id: 'code', bytes }] }] },
    ])
  function check(n, expectedDigest, expectedValues) {
    peer.tick(host.tick(n, 10 + n))
    for (const side of [host, peer]) {
      assert.equal(side.digest, expectedDigest)
      assert.deepEqual([side.step(10, 0), side.step(10, 3)], expectedValues)
    }
  }
  update(await compile('pulse.ts'))
  const pulse = await ready()
  check(1, pulse.digest, [13, 13])
  update(await compile('offset.ts'))
  const offset = await ready()
  assert.notEqual(pulse.digest, offset.digest)
  check(2, pulse.digest, [13, 13])
  host.finish()
  peer.finish()
  check(3, offset.digest, [16, 10])
  publish([shared])
  const base = await ready()
  check(4, offset.digest, [16, 10])
  host.finish()
  peer.finish()
  check(5, base.digest, [10, 10])
})

test('membership reselects approved alternatives, never historical or broken editions', async (t) => {
  const { host, peer, publish, ready, roster } = fixture(t, advanced)
  publish([latest, shared])
  assert.deepEqual((await ready()).roots, ['new'])
  host.setPlayers([{ id: 'alice', capabilities: ['add.v1'] }])
  assert.equal(host.tick(1, 10), undefined)
  assert.deepEqual((await ready()).roots, ['shared'])
  peer.tick(host.tick(1, 10))
  publish([latest])
  await assert.rejects(host.propose(), /No compatible world/)
  peer.tick(host.tick(2, 20))
  assert.equal(peer.get('shared'), 5)
  host.finish()
  assert.equal(host.tick(3, 30), undefined)
  host.setPlayers(roster)
  publish([{ ...latest, requires: ['withdrawn'] }, shared])
  assert.deepEqual((await ready()).roots, ['shared'])
  peer.tick(host.tick(3, 30))
  assert.equal(peer.digest, host.digest)
})

test('no early start, late window, receipt replay, invalid tick or unprepared swap', async (t) => {
  const { host, peer, publish } = fixture(t)
  publish([{ ...shared, end: 20 }])
  const first = await host.propose()
  const receipt = await peer.stage(first)
  assert.equal(host.ack('mallory', receipt), false)
  assert.equal(host.tick(1, 11), undefined)
  assert.equal(host.ack('alice', receipt), true)
  assert.equal(host.tick(1, 9), undefined)
  assert.equal(host.tick(1, 20), undefined)
  const second = await host.propose()
  assert.equal(host.ack('alice', receipt), false)
  const next = await peer.stage(second)
  assert.equal(host.ack('alice', next), true)
  const frame = host.tick(1, 14)
  assert.throws(() => peer.tick({ ...frame, tick: 3 }), /discontinuity/)
  assert.throws(() => peer.tick({ ...frame, digest: 'wrong' }), /state required/)
  peer.tick(frame)
  assert.throws(() => peer.tick(frame), /discontinuity/)
  assert.equal(host.get('shared'), peer.get('shared'))
})
