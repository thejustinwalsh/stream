// ESM cycles are legal. Collapse each strongly connected component for the
// dependency calculation, retaining a separate immutable object per output.
// Lazy edges stay on the node. They must resolve but never force a preload.
export function applicationGraph(files, { entry = 'index.html', capability = 'web.v1' } = {}) {
  const nodes = new Map()
  const id = (path) => (path === entry ? 'shell' : 'web.' + path.replaceAll('/', '.'))
  const ids = new Set()
  for (const { path, imports = [], lazy = [], bytes } of files) {
    if (
      !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) ||
      path.split('/').some((p) => p.startsWith('.')) ||
      ids.has(id(path)) ||
      !(bytes instanceof Uint8Array)
    )
      throw Error('Invalid or duplicate application file ' + path)
    ids.add(id(path))
    nodes.set(path, { path, imports: [...new Set(imports)].sort(), lazy: [...new Set(lazy)].sort(), bytes })
  }
  if (!nodes.has(entry)) throw Error('Missing application entry')
  let visit = 0
  const pending = []
  function walk(n) {
    n.first = n.low = ++visit
    pending.push(n)
    for (const dep of n.lazy) if (!nodes.has(dep)) throw Error('Missing lazy application module ' + dep)
    for (const dep of n.imports) {
      const child = nodes.get(dep)
      if (!child) throw Error('Missing application dependency ' + dep)
      if (!child.first) {
        walk(child)
        n.low = Math.min(n.low, child.low)
      } else if (!child.group) n.low = Math.min(n.low, child.first)
    }
    if (n.first !== n.low) return
    const members = []
    let other
    do {
      other = pending.pop()
      members.push(other)
      other.group = members
    } while (other !== n)
  }
  for (const node of nodes.values()) if (!node.first) walk(node)
  return [nodes.get(entry), ...[...nodes.values()].filter((n) => n.path !== entry)].map(
    ({ group, bytes, path, imports, lazy }) => {
      const external = new Set()
      for (const member of group)
        for (const dep of member.imports) {
          const child = nodes.get(dep)
          if (child.group !== group) for (const peer of child.group) external.add(id(peer.path))
        }
      return {
        id: id(path),
        requires: [...external].sort(),
        variants: [
          {
            capability,
            data: { path, imports, lazy, peers: group.map((n) => n.path).sort() },
            assets: [{ id: 'file', bytes }],
          },
        ],
      }
    },
  )
}

// Keep the literal import visible to the bundler and its CSS preloader.
// Import types and strings are not executable edges. Never rewrite a
// computed path into a code loader based on untrusted graph input.
export async function bindImports(source, file, runtime, resolveId) {
  const { parseSync } = await import('rolldown/utils')
  const parsed = parseSync(file, source)
  if (parsed.errors.length) throw Error('Invalid source for Stream bindings ' + file)
  const edges = []
  function scan(node) {
    if (!node || typeof node !== 'object') return
    if (node.type === 'ImportExpression') {
      if (node.source.type !== 'Literal' || typeof node.source.value !== 'string' || node.options)
        throw Error('Declare a static module boundary in ' + file)
      edges.push(node)
      return
    }
    for (const child of Object.values(node)) scan(child)
  }
  scan(parsed.program)
  if (!edges.length) return
  if (source.includes('__streamDemand')) throw Error('Reserved identifier in ' + file)
  for (const edge of edges.sort((a, b) => b.start - a.start)) {
    const id = resolveId(edge.source.value)
    if (!/^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/.test(id)) throw Error('Invalid module id ' + id)
    const item = source.slice(edge.start, edge.end)
    if (!item.startsWith('import')) throw Error('Invalid import position')
    source =
      source.slice(0, edge.start) +
      '__streamDemand(' +
      JSON.stringify(id) +
      ',()=>' +
      item +
      ')' +
      source.slice(edge.end)
  }
  return 'import { demand as __streamDemand } from ' + JSON.stringify(runtime) + '\n' + source
}
