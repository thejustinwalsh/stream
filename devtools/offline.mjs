import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readHead, readPlan, regular } from '../spike/local-release.mjs'
import { verifyPlan } from '../spike/plan.mjs'
import { graphFromRows } from './graph.mjs'

function staticGraph(plan, { roots, now, capabilities }) {
  if (capabilities !== undefined) throw Error('--capability applies to system and tree graphs only')
  const demand = roots === undefined ? undefined : new Set(typeof roots === 'string' ? [roots] : roots)
  // A frame companion shares its owner's eligibility. It never gates the
  // owner or contributes to the owner's revision.
  const rows = plan.groups.map(({ id, alongside, start, end, requires, assets }) => {
    if (alongside && demand?.has(alongside)) demand.add(id)
    return {
      id,
      parent: alongside ?? null,
      available: true,
      start,
      end,
      requires,
      variants: [{ capability: 'static', data: null, assets }],
    }
  })
  const graph = graphFromRows(rows, { now, roots: demand })
  graph.revision = plan.revision
  for (const [i, group] of plan.groups.entries()) {
    const node = graph.nodes[i]
    node.parent = null
    node.capability = null
    node.activate = group.activate
    if (group.alongside) node.alongside = group.alongside
    node.revision = group.revision
    node.assets = group.assets
  }
  return graph
}

async function releaseGraph(path, options) {
  if (options.target !== undefined || options.inputs !== undefined)
    throw Error('--target and --inputs require a source file')
  const text = await readHead(path)
  const head = JSON.parse(text)
  if (head?.snapshot === undefined) return staticGraph((await readPlan(path, text)).plan, options)
  const { openTreeFeed } = await import('../spike/distribution.mjs')
  // A fresh feed validates one snapshot and its ordered state. Nothing
  // acquires assets, evaluates operations or follows a module entry.
  const feed = openTreeFeed({
    read: async (hash) => readFile(await regular(join(path, 'objects', hash))),
  })
  try {
    await feed.update(head)
    return graphFromRows(feed.tree.rows(), { ...options, sequence: feed.head.sequence })
  } finally {
    feed.dispose()
  }
}

export async function readGraph(path, options = {}) {
  if (typeof path !== 'string' || /^[a-z][\w+.-]*:/i.test(path))
    throw Error('Expected a trusted local graph file or release directory')
  const entry = await lstat(path)
  if (entry.isDirectory()) return releaseGraph(path, options)
  if (!entry.isFile() || !/\.m?[jt]s$/.test(path))
    throw Error('Expected a local JavaScript or TypeScript graph')
  if (options.target === undefined) {
    const { compileGraph } = await import('../spike/compiler.mjs')
    const { plan } = await compileGraph(path, { inputs: options.inputs, assetRoots: options.assetRoots })
    if (!verifyPlan(plan)) throw Error('Compiler returned an invalid plan')
    return staticGraph(plan, options)
  }
  if (!/\.m?ts$/.test(path)) throw Error('Expected a local TypeScript system graph')
  const { compileSystems } = await import('../spike/systems.mjs')
  const { buildTree } = await import('../spike/tree-build.mjs')
  const { createTree } = await import('../spike/tree.mjs')
  const { specs } = compileSystems(path, options)
  const tree = createTree()
  try {
    buildTree(tree, specs)
    return graphFromRows(tree.rows(), options)
  } finally {
    tree.dispose()
  }
}
