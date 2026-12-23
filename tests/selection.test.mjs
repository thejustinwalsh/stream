import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildTree,
  connectTree,
  createTree,
  defineStream,
  view,
  readView,
  defer,
  required,
  trait,
} from '@automata-pinata/stream'

function row(id, byte, patch = {}) {
  return {
    id,
    variants: [{ capability: 'game', data: { id }, assets: [{ id: 'bytes', bytes: Uint8Array.of(byte) }] }],
    ...patch,
  }
}
const Track = trait(required())
const registry = defineStream({ track: Track })
const card = view({ track: Track })
const lobby = view({ card, poster: defer('poster') })

test('tree views and Koota declarations enforce the same stable trait registry', async (t) => {
  const tree = createTree()
  t.after(() => tree.dispose())
  const impostor = Object.assign(() => {}, { schema: {} })
  for (const traits of [{ track: impostor }, { 'bad id': Track }, { track: Track, alias: Track }]) {
    assert.throws(() => defineStream(traits))
    await assert.rejects(connectTree(tree, { traits, operations: {}, read: assert.fail }), /trait|identifier/)
  }
})

async function setup(t, options = {}) {
  const tree = createTree()
  const storage = new Map(),
    reads = []
  const install = (dependencies, includePoster = false) => {
    const result = buildTree(tree, [
      row('host', 1),
      row('geometry', 3),
      row('physics', 4, { requires: ['geometry'] }),
      row('weather', dependencies.includes('weather') ? 55 : 5),
      row('ads', 6),
      ...(includePoster ? [row('poster', 7)] : []),
      row('world', 2),
      row('track', 8, { parent: 'world', requires: dependencies }),
    ])
    for (const [key, value] of result.objects) storage.set(key, value)
  }
  install(['physics'])
  const graph = await connectTree(tree, {
    operations: {
      game: ({ data, dependencies, assets }) => ({
        ...data,
        links: [...dependencies.keys()],
        byte: assets.get('bytes')[0],
      }),
    },
    read: async (hash) => {
      const value = storage.get(hash)
      reads.push(value[0])
      return value
    },
    traits: registry.traits,
    roots: ['host'],
    ...options,
  })
  t.after(async () => {
    await graph.dispose()
    tree.dispose()
  })
  return { graph, install, reads, storage }
}

test('the frozen declaration registry binds the same Koota traits in tree views', async (t) => {
  const bindings = { track: Track }
  const stream = defineStream(bindings)
  bindings.track = trait(required())
  assert.ok(Object.isFrozen(stream.traits))
  assert.equal(stream.traits.track, Track)
  const { graph } = await setup(t, { traits: stream.traits })
  const live = await graph.request(card)
  assert.equal(live.read().track.id, 'track')
})

test('invalid view strings and absent required features fail before reads, deferred features can arrive later', async (t) => {
  const failures = []
  const { graph, reads, install } = await setup(t, { onFailure: (failure) => failures.push(failure) })
  for (const field of ['', 'bad id', 'a'.repeat(129), defer('bad id')]) {
    await assert.rejects(graph.request(view({ field })), /Invalid Stream identifier/)
  }
  const typo = view({ nested: view({ rules: 'trak' }) })
  await assert.rejects(graph.request(typo), /missing required feature trak/)
  assert.equal(graph.peek(typo).status, 'failed')
  assert.deepEqual(failures, [{ stage: 'plan', code: 'invalid', feature: 'trak' }])
  assert.deepEqual(reads, [])
  const live = await graph.request(lobby)
  assert.equal(live.read().poster.status, 'unavailable')
  await assert.rejects(graph.prepare(typo), /missing required feature trak/)
  assert.equal(graph.commit(), false)
  install(['physics'], true)
  assert.ok(await graph.prepare(lobby))
  assert.ok(graph.commit())
  assert.equal(live.read().poster.status, 'ready')
})

test('a masked child still fetches invisible parent, recursive dependencies and required host roots', async (t) => {
  const { graph, reads, install } = await setup(t)
  const source = graph.request(lobby)
  assert.equal(source, graph.request(lobby))
  const current = await source
  const result = current.read()
  assert.deepEqual(reads.sort(), [1, 2, 3, 4, 8])
  assert.deepEqual(Object.keys(result), ['card', 'poster'])
  assert.equal(result.poster.status, 'unavailable')
  assert.equal(result.card.track, undefined)
  assert.throws(() => readView(view({ track: Track }), result.card), /reference/)
  assert.deepEqual(readView(card, result.card).track.links, ['world', 'physics'])
  assert.equal(graph.peek(lobby).live, current)
  assert.ok(Object.isFrozen(result))
  assert.ok(Object.isFrozen(readView(card, result.card)))
  let calls = 0
  current.subscribe(() => calls++)
  install(['physics', 'weather'], true)
  reads.length = 0
  assert.equal(await graph.prepare(lobby), true)
  assert.deepEqual(reads.sort(), [55, 7])
  assert.equal(current.read(), result)
  assert.ok(graph.commit())
  assert.equal(calls, 1)
  assert.equal(current.read().poster.status, 'ready')
  assert.deepEqual(readView(card, current.read().card).track.links, ['world', 'physics', 'weather'])
  assert.equal(await graph.request(lobby), current)
  assert.equal(await graph.prepare(lobby), true)
  assert.ok(graph.commit())
  assert.equal(calls, 1)
  const prior = current.read()
  const other = view({ ads: 'ads' })
  await assert.rejects(graph.request(other), /replace/)
  assert.equal(current.read(), prior)
  assert.ok(!reads.includes(6))
  assert.ok(await graph.prepare(other))
  assert.ok(graph.commit())
  assert.throws(current.read, { name: 'AbortError' })
  assert.deepEqual(graph.active().sort(), ['ads', 'host'])
})

test('a missing indirect asset vetoes the whole mandatory view even when that asset is also deferred', async (t) => {
  const { graph, install, storage } = await setup(t)
  const selection = view({ card, weather: defer('weather') })
  const live = await graph.request(selection)
  const old = live.read()
  install(['physics', 'weather'])
  for (const [hash, body] of storage) if (body[0] === 55) storage.delete(hash)
  assert.ok(await graph.prepare(selection))
  assert.equal(graph.commit(), false)
  graph.discard()
  assert.equal(live.read(), old)
  assert.deepEqual(readView(card, live.read().card).track.links, ['world', 'physics'])
})

test('invalid trait or absent mandatory host root denies entry without cold loading the rest', async (t) => {
  const { graph, reads } = await setup(t, { roots: ['never'] })
  await assert.rejects(graph.request(view({ bad: trait(required()) })), /Unknown Stream/)
  assert.equal(reads.length, 0)
  await assert.rejects(graph.request(lobby), /missing required feature never/)
  assert.deepEqual(reads, [])
  assert.deepEqual(graph.active(), [])
  assert.ok(!reads.includes(6))
})

test('a deferred and a mandatory use of the same root stay mandatory', async (t) => {
  const { graph } = await setup(t)
  const requiredPoster = view({ poster: 'poster', nested: lobby })
  await assert.rejects(graph.request(requiredPoster), /unavailable/)
  assert.equal(graph.peek(requiredPoster).status, 'failed')
  assert.equal(graph.staged(), undefined)
})

test('readers join a manual preparation and wait through a host veto until commit', async (t) => {
  let allowed = false
  const { graph, reads } = await setup(t, { canActivate: () => allowed })
  const staging = graph.prepare(lobby)
  const waiting = graph.request(lobby)
  assert.equal(graph.peek(lobby).status, 'pending')
  assert.ok(await staging)
  assert.equal(graph.commit(), false)
  assert.deepEqual(graph.active(), [])
  assert.equal(graph.request(lobby), waiting)
  assert.equal(graph.peek(lobby).status, 'pending')
  allowed = true
  assert.ok(graph.commit())
  assert.equal((await waiting).read().poster.status, 'unavailable')
  assert.deepEqual(reads.sort(), [1, 2, 3, 4, 8])
})

test('discard and supersession reject cold readers without closing their replacements', async (t) => {
  const { graph } = await setup(t)
  assert.ok(await graph.prepare(lobby))
  const discarded = graph.request(lobby)
  graph.discard()
  await assert.rejects(discarded, { name: 'AbortError' })
  const superseded = graph.request(lobby)
  const next = graph.prepare(card)
  await assert.rejects(superseded, { name: 'AbortError' })
  const incoming = graph.request(card)
  assert.ok(await next)
  assert.equal(graph.peek(card).status, 'pending')
  assert.ok(graph.commit())
  assert.equal((await incoming).read().track.id, 'track')
})

test('a failed cold validation settles even when a valid read starts in the same tick', async (t) => {
  const { graph } = await setup(t)
  const failure = graph.request(view({ bad: trait(required()) }))
  const successful = graph.request(card)
  await assert.rejects(failure, /Unknown Stream/)
  assert.equal((await successful).read().track.id, 'track')
})
