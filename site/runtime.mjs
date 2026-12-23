import { buildTree, connectTree, createTree, view } from '@automata-pinata/stream'
import { graphFromRows } from '@automata-pinata/stream/graph'

const inputs = ['palette', 'pattern']
const encoder = new TextEncoder()
const decoder = new TextDecoder()

// A, B, …, Z, AA, … are human labels. Stream computes the actual revisions.
function label(sequence) {
  let text = ''
  while (sequence > 0) {
    text = String.fromCharCode(65 + ((sequence - 1) % 26)) + text
    sequence = Math.floor((sequence - 1) / 26)
  }
  return text
}

function publish(tree, { palette, pattern }, sequence) {
  const print = { revision: label(sequence), palette, pattern }
  const { objects } = buildTree(tree, [
    ...inputs.map((id) => {
      const bytes = encoder.encode(JSON.stringify({ [id]: print[id] }))
      return { id, variants: [{ capability: 'ink.v1', data: null, assets: [{ id, bytes }] }] }
    }),
    {
      id: 'print',
      requires: inputs,
      variants: [{ capability: 'print.v1', data: { revision: print.revision } }],
    },
  ])
  const graph = graphFromRows(tree.rows(), { roots: 'print', sequence })
  return { print, objects, graph }
}

// Each attempt has its own delivery controls. An unchanged object can skip
// read() altogether because the live selection still owns its verified bytes.
function delivery(release, hold) {
  const arrived = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const reads = new Set()
  const target = release.graph.nodes.find(({ id }) => id === hold)?.assets[0]?.hash
  return {
    held: hold,
    reads,
    failures: [],
    arrived: arrived.promise,
    resume: resume.resolve,
    async read(hash, { signal }) {
      const bytes = release.objects.get(hash)
      reads.add(hash)
      if (hash !== target) return bytes
      arrived.resolve()
      signal.addEventListener('abort', () => resume.resolve(), { once: true })
      const corrupt = await resume.promise
      signal.throwIfAborted()
      if (!corrupt) return bytes
      // Return the right number of bytes with a wrong digest. Leave the
      // published object intact so the same proposal can be retried.
      const copy = bytes.slice()
      copy[0] ^= 1
      return copy
    },
  }
}

export async function createPrint({ palette = 'cobalt', pattern = 'arcs' } = {}) {
  const tree = createTree()
  const selection = view({ print: 'print' })
  let sequence = 1
  let release = publish(tree, { palette, pattern }, sequence)
  let attempt = delivery(release)
  const connection = await connectTree(tree, {
    operations: {
      'ink.v1': ({ id, assets }) => JSON.parse(decoder.decode(assets.get(id)))[id],
      'print.v1': ({ data, dependencies }) => ({ ...data, ...Object.fromEntries(dependencies) }),
    },
    read: (hash, options) => attempt.read(hash, options),
    onFailure: (failure) => attempt.failures.push(failure),
  })
  const live = await connection.request(selection)

  function state() {
    const current = live.read().print
    const candidate = release.print.revision === current.revision ? null : release.print
    const plan = candidate ? connection.staged() : connection.plan()
    const blocked = plan?.blocked ?? []
    const phase = !candidate ? 'live' : !plan ? 'waiting' : blocked.length ? 'failed' : 'ready'
    const assets = {}
    for (const {
      id,
      assets: [file],
    } of release.graph.nodes) {
      if (!file) continue
      const { hash, size } = file
      let status = 'verified'
      if (!attempt.reads.has(hash)) status = 'cached'
      else if (!plan) status = attempt.held === id ? 'held' : 'delivered'
      else if (blocked.some((item) => item.id === id)) status = 'failed'
      assets[id] = { hash, size, status }
    }
    return {
      live: current,
      candidate: structuredClone(candidate),
      phase,
      assets,
      graph: structuredClone(release.graph),
      blocked,
      failures: [...attempt.failures],
    }
  }

  async function prepare(hold) {
    attempt = delivery(release, hold)
    attempt.done = connection.prepare(selection)
    // A cached input never reaches our gate. Also return if superseded.
    await Promise.race([attempt.arrived, attempt.done])
  }

  async function finish(corrupt) {
    attempt.resume(corrupt)
    await attempt.done
  }

  return {
    state,
    stage(changes, { hold } = {}) {
      release = publish(tree, { ...live.read().print, ...changes }, ++sequence)
      return prepare(hold)
    },
    release: () => finish(false),
    fail: () => finish(true),
    async retry() {
      if (connection.staged()?.blocked.length) await prepare()
    },
    commit: () => connection.commit(),
    async dispose() {
      try {
        await connection.dispose()
      } finally {
        tree.dispose()
      }
    },
  }
}
