import { buildTree, createTree } from '@automata-pinata/stream'
import { graphFromRows } from '@automata-pinata/stream/graph'

const next = { cobalt: 'coral', coral: 'orchid', orchid: 'cobalt' }
const encoder = new TextEncoder()
const decoder = new TextDecoder()

// Only change the edited input. The print inherits its revision from its
// dependencies, so a round trip to the same inputs gives the same graph.
function publish(tree, palette, pattern) {
  const inputs = pattern ? { palette, pattern } : { palette }
  const { objects } = buildTree(tree, [
    ...Object.entries(inputs).map(([id, value]) => {
      const bytes = encoder.encode(JSON.stringify({ [id]: value }))
      return { id, variants: [{ capability: 'ink.v1', data: null, assets: [{ id, bytes }] }] }
    }),
    { id: 'print', requires: Object.keys(inputs), variants: [{ capability: 'print.v1', data: null }] },
  ])
  return objects
}

// Read each copy from its own tree and object store, including before a sync.
function read({ tree, objects }) {
  const graph = graphFromRows(tree.rows(), { roots: 'print' })
  const print = { graph, pattern: null }
  for (const node of graph.nodes) {
    for (const { id, hash } of node.assets) {
      print[id] = JSON.parse(decoder.decode(objects.get(hash)))[id]
    }
  }
  return print
}

function prepare(reader, author, wire) {
  const missing = author.graph.nodes
    .flatMap((node) => node.assets)
    .filter(({ hash }) => !reader.objects.has(hash))
  reader.wire = wire
  reader.transfer = {
    treeBytes: wire.byteLength,
    blobBytes: missing.reduce((sum, file) => sum + file.size, 0),
    missing,
  }
}

function receive(reader, author, mode) {
  if (mode === 'snapshot') {
    reader.tree?.dispose()
    reader.tree = createTree({ subscriber: true })
  }
  if (reader.tree.receive(reader.wire, mode).pending) throw Error('Missing Loro operations')
  for (const { hash } of reader.transfer.missing) {
    reader.objects.set(hash, author.objects.get(hash).slice())
  }
  reader.wire = null
  const expected = author.tree.version()
  const actual = reader.tree.version()
  if (expected.length !== actual.length || expected.some((byte, i) => byte !== actual[i]))
    throw Error('Replica did not reach the author’s version')
}

export function createReplicas() {
  const author = { tree: createTree() }
  const delta = { objects: new Map() }
  const snapshot = { objects: new Map() }
  let edits = 0

  function publishEdit(palette, pattern) {
    author.objects = publish(author.tree, palette, pattern)
    const print = read(author)
    const full = author.tree.snapshot()
    // Each preview uses the last delivered version, even after several edits.
    prepare(delta, print, delta.tree ? author.tree.delta(delta.tree.version()) : full)
    prepare(snapshot, print, full)
    edits++
  }

  function sync() {
    if (!edits) return false
    receive(delta, author, delta.tree ? 'update' : 'snapshot')
    receive(snapshot, author, 'snapshot')
    edits = 0
    return true
  }

  publishEdit('cobalt', 'arcs')
  sync()

  return {
    editPalette() {
      const { palette, pattern } = read(author)
      publishEdit(next[palette], pattern)
    },
    togglePattern() {
      const { palette, pattern } = read(author)
      publishEdit(palette, pattern ? null : 'arcs')
    },
    sync,
    state() {
      const print = read(author)
      function report(reader) {
        const copy = read(reader)
        const matches = copy.graph.revision === print.graph.revision
        return { ...copy, matches, ...structuredClone(reader.transfer) }
      }
      return { author: print, delta: report(delta), snapshot: report(snapshot), pending: edits > 0, edits }
    },
    dispose() {
      for (const peer of [author, delta, snapshot]) peer.tree.dispose()
    },
  }
}
