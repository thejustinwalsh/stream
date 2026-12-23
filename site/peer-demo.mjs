import { buildTree, createTree } from '@automata-pinata/stream'
import { graphFromRows } from '@automata-pinata/stream/graph'
import { LoroDoc, VersionVector } from '../spike/loro.mjs'

function specs(to) {
  const hues = { id: 'hues', bytes: Uint8Array.of(30, to) }
  return [
    { id: 'palette', variants: [{ capability: 'palette.v1', data: null, assets: [hues] }] },
    { id: 'glow', requires: ['palette'], variants: [{ capability: 'glow.v1', data: null }] },
  ]
}

function receive(tree, bytes, mode = 'update') {
  if (tree.receive(bytes, mode).pending) throw Error('Missing Loro operations')
}

function operations(version) {
  const vector = VersionVector.decode(version)
  try {
    return vector.toJSON()
  } finally {
    vector.free()
  }
}

function start() {
  const a = createTree()
  const b = createTree()
  try {
    const { snapshot, objects } = buildTree(a, specs(210))
    receive(b, snapshot, 'snapshot')
    const from = b.version()

    // Capture both updates before either author sees the other edit.
    const { delta, added } = buildTree(a, specs(135))
    b.setAvailable('palette', false)

    // buildTree writes through a fresh draft peer. Identify each writer by
    // the peer it added to the common vector, before merging either edit.
    const base = operations(from)
    const writer = (tree) => [...operations(tree.version()).keys()].find((id) => !base.has(id))
    const peers = [...base.keys(), writer(a), writer(b)]
    return {
      peers,
      snapshot,
      a,
      b,
      stores: { a: new Map([...objects, ...added]), b: objects },
      updates: { a: delta, b: b.delta(from) },
      snapshotBytes: snapshot.byteLength,
      sent: { a: false, b: false },
      replayed: false,
      enableBytes: 0,
      fetchedBytes: 0,
    }
  } catch (error) {
    a.dispose()
    b.dispose()
    throw error
  }
}

function describe(rows, store, labels = store) {
  const graph = graphFromRows(rows, { roots: 'glow' })
  const glow = graph.nodes.find((node) => node.id === 'glow')
  // Blocked nodes omit assets in the projection. Their authored rows retain them.
  const palette = rows.find((row) => row.id === 'palette')
  const { hash, size } = palette.variants[0].assets[0]
  return {
    // The guide can label a missing hash from A before B fetches that file.
    hues: [...(store.get(hash) ?? labels.get(hash))],
    hash,
    size,
    missing: store.has(hash) ? null : hash,
    available: palette.available,
    glow: glow.status,
    reason: glow.reason,
    graph,
  }
}

export function createPeerDemo() {
  let round = start()

  function state() {
    const { a, b, stores, updates, snapshotBytes, sent, replayed, enableBytes } = round
    const left = a.rows()
    const right = b.rows()
    const av = a.version()
    const bv = b.version()
    function counts(version) {
      const ops = operations(version)
      return round.peers.map((id) => ops.get(id) ?? 0)
    }
    // Two blocked graphs can have the same projection despite different definitions.
    const converged =
      av.length === bv.length &&
      av.every((byte, i) => byte === bv[i]) &&
      JSON.stringify(left) === JSON.stringify(right)
    return {
      a: describe(left, stores.a),
      b: describe(right, stores.b, stores.a),
      vectors: { a: counts(av), b: counts(bv) },
      sent: { ...sent },
      bytes: { a: updates.a.byteLength, b: updates.b.byteLength },
      snapshotBytes,
      converged,
      replayed,
      enabled: enableBytes > 0,
      enableBytes,
      fetchedBytes: round.fetchedBytes,
    }
  }

  function send(author) {
    if (author !== 'a' && author !== 'b') throw Error('Expected author a or b')
    receive(author === 'a' ? round.b : round.a, round.updates[author])
    round.sent[author] = true
  }

  function dispose() {
    round.a.dispose()
    round.b.dispose()
  }

  return {
    state,
    // Decode copies of the authored packets. Importing them here never
    // delivers an update to either author's actual tree.
    history() {
      const doc = new LoroDoc()
      try {
        doc.import(round.snapshot)
        const base = doc.version()
        try {
          for (const update of Object.values(round.updates)) doc.import(update)
          const { changes } = doc.exportJsonUpdates(base, undefined, false)
          function label(id) {
            const [counter, peer] = id.split('@')
            const writer = ['Base', 'A', 'B'][round.peers.indexOf(peer)]
            return writer + '·' + (Number(counter) + 1)
          }
          return changes
            .map(({ id, deps, ops }) => ({
              id: label(id),
              parents: deps.map(label).sort(),
              field: ops[0].content.key,
              value: ops[0].content.value,
            }))
            .sort((x, y) => x.id.localeCompare(y.id))
        } finally {
          base.free()
        }
      } finally {
        doc.free()
      }
    },
    send,
    replay() {
      if (!state().converged) return
      send('a')
      send('b')
      round.replayed = true
    },
    enable() {
      if (round.enableBytes || !state().converged) return
      const { a, b } = round
      const from = b.version()
      b.setAvailable('palette', true)
      const update = b.delta(from)
      receive(a, update)
      round.updates.enable = update
      round.enableBytes = update.byteLength
    },
    fetch() {
      const { enabled, b } = state()
      if (!enabled || !b.missing) return
      const bytes = round.stores.a.get(b.missing).slice()
      round.stores.b.set(b.missing, bytes)
      round.fetchedBytes = bytes.byteLength
    },
    reset() {
      const next = start()
      dispose()
      round = next
    },
    dispose,
  }
}
