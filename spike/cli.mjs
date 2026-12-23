#!/usr/bin/env node
// Graph entry points are read as source data. Never import the author's module.
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { digest, verifyPlan } from './plan.mjs'
import { parseHead, releaseHead, sha } from './release.mjs'
import { checkedBytes, readHead, readPlan, regular } from './local-release.mjs'

const help = `Stream · checked JavaScript and TypeScript graphs and effects
  check   <game.mjs> [--root <id> ...]
  explain <game.mjs> [--root <id> ...]
  graph   <file-or-release-directory> [--format json|dot] [--out <new-file>]
          [--root <id> ...] [--at <epoch-ms>] [--capability <name> ...]
          [--target js|wasm] [--inputs <json>]
  build   <game.mjs> [--root <id> ...] --out <directory>
  verify  <directory>
  effect  <effect.ts> --out <empty-directory>
  systems <graph.stream.ts> --target js|wasm|module [--inputs <json>] --out <empty-directory>

Use trusted local .js, .mjs, .ts or .mts graph modules with a default game export.
Each root selects a feature and its dependencies. Omit to include all.
Graph marks demand in the full graph at epoch 0 by default. It assumes all
declared capabilities unless specified and reads release metadata only.
Use --target for graphs containing Effect steps.
Build writes immutable objects and plans, then replaces head.json.
Author commands check the graph and its imports without executing module code.
Verify reads only the static release.
Effect compiles a local .ts or .mts default function with three number inputs
and one i32 return expression to step.wasm, step.mjs and index.json.`

const json = (value) => Buffer.from(JSON.stringify(value))

// Pin a verified plan once, then fetch only the requested objects. Advancing
// head.json later cannot mix revisions. Hashes check integrity only.
export async function openRelease(directory) {
  const root = resolve(directory)
  const { head, plan, sizes } = await readPlan(root, await readHead(root))
  async function read(hash, { signal } = {}) {
    signal?.throwIfAborted()
    if (!sizes.has(hash)) throw Error('Unknown asset in this release')
    const bytes = await checkedBytes(join(root, 'objects', hash), hash, signal)
    if (bytes.length !== sizes.get(hash)) throw Error('Asset size mismatch for ' + hash)
    return bytes
  }
  return { head, plan, read }
}

export async function readRelease(directory) {
  const { head, plan, read } = await openRelease(directory)
  const blobs = new Map()
  for (const { assets } of plan.groups)
    for (const { hash } of assets) if (!blobs.has(hash)) blobs.set(hash, await read(hash))
  return { head, plan, blobs }
}

export async function publish(directory, { plan, blobs }) {
  if (!verifyPlan(plan)) throw Error('Invalid release plan')
  const hash = digest(json(plan))
  for (const path of [directory, join(directory, 'plans'), join(directory, 'objects')]) {
    await mkdir(path, { recursive: true })
    if (!(await lstat(path)).isDirectory()) throw Error('Expected a local directory at ' + path)
  }
  const pointer = join(directory, 'head.json')
  const old = await regular(pointer)
    .then((file) => readFile(file, 'utf8'))
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  const previous = old === undefined ? undefined : parseHead(old)
  // One writer owns the directory. A retry preserves the sequence, while
  // republishing an earlier plan after another release advances it.
  const same = previous?.revision === plan.revision && previous.hash === hash
  const sequence = same && previous.sequence ? previous.sequence : (previous?.sequence ?? 0) + 1
  const head = releaseHead({ schema: 1, revision: plan.revision, hash, sequence })
  // Use a scratch directory on the same volume. Hard links install immutable
  // files exclusively. A retry can reuse content only if its bytes match.
  const scratch = await mkdtemp(join(directory, '.prepare-'))
  try {
    async function put(key, bytes, hash) {
      if (!sha.test(hash) || !bytes || digest(bytes) !== hash) throw Error('Invalid bytes for ' + key)
      const from = join(scratch, hash)
      const to = join(directory, key)
      await writeFile(from, bytes, { flag: 'wx' })
      try {
        await link(from, to)
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
      await checkedBytes(to, hash)
    }
    const needed = new Set(plan.groups.flatMap(({ assets }) => assets.map(({ hash }) => hash)))
    for (const hash of needed) await put(join('objects', hash), blobs.get(hash), hash)
    await put(join('plans', head.hash + '.json'), json(plan), head.hash)
    if (old !== JSON.stringify(head)) {
      const next = join(scratch, 'head.json')
      await writeFile(next, json(head))
      await rename(next, pointer)
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  return head
}

async function effect(input, directory) {
  if (!/\.m?ts$/.test(input) || /^[a-z]+:\/\//i.test(input))
    throw Error('Expected a trusted local TypeScript effect (.ts or .mts)')
  const { buildEffect } = await import('./effect-build.mjs')
  const { wasm, js } = buildEffect(await readFile(await regular(input), 'utf8'), input)
  const outputs = { 'step.wasm': wasm, 'step.mjs': js }
  const files = {}
  for (const [name, bytes] of Object.entries(outputs))
    files[name] = { sha256: digest(bytes), size: bytes.length }
  const index = { schema: 1, capability: 'step.i32.v1', files }

  await install(directory, new Map([...Object.entries(outputs), ['index.json', json(index)]]))
  return index
}

async function install(directory, files) {
  const current = await lstat(directory).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (current && (!current.isDirectory() || (await readdir(directory)).length))
    throw Error('Effect output must be a new or empty directory at ' + directory)
  // Install the files together. A directory rename also fails if a
  // concurrent writer populated the destination after the check above.
  const parent = dirname(directory)
  await mkdir(parent, { recursive: true })
  const scratch = await mkdtemp(join(parent, '.effect-'))
  try {
    for (const [name, bytes] of files) {
      const path = join(scratch, name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: 'wx' })
    }
    await rename(scratch, directory)
  } catch (error) {
    await rm(scratch, { recursive: true, force: true })
    throw error
  }
}

async function systems(input, values) {
  if (values.root || !values.out || !/\.m?ts$/.test(input)) throw Error(help)
  const { compileSystems } = await import('./systems.mjs')
  const { buildTree } = await import('./tree-build.mjs')
  const { createTree } = await import('./tree.mjs')
  const { encodeRelease } = await import('./distribution.mjs')
  const { specs, files } = compileSystems(input, {
    inputs: values.inputs === undefined ? {} : JSON.parse(values.inputs),
    target: values.target,
  })
  const tree = createTree()
  try {
    const release = encodeRelease(buildTree(tree, specs))
    for (const [name, bytes] of release.files) files.set(name, bytes)
    files.set('head.json', json(release.head))
    await install(resolve(values.out), files)
    return release.head
  } finally {
    tree.dispose()
  }
}

async function graph(input, { format = 'json', at = '0', root, capability, target, inputs, out }) {
  if (!['json', 'dot'].includes(format)) throw Error('Expected --format json or dot')
  if (!/^-?\d+$/.test(at)) throw Error('Expected --at in UTC epoch milliseconds')
  const { readGraph } = await import('../devtools/offline.mjs')
  const { toDot } = await import('../devtools/graph.mjs')
  const result = await readGraph(input, {
    now: Number(at),
    roots: root,
    capabilities: capability,
    target,
    inputs: inputs === undefined ? undefined : JSON.parse(inputs),
  })
  const text = format === 'dot' ? toDot(result) : JSON.stringify(result, null, 2)
  if (out === undefined) return console.log(text)
  await writeFile(out, text + '\n', { flag: 'wx' })
}

function explain(plan, roots) {
  const time = (value) => (value == null ? 'unbounded' : new Date(value).toISOString())
  console.log('Revision', plan.revision, '\nSimulation', plan.simDigest)
  for (const [i, group] of plan.groups.entries()) {
    const requiredBy = plan.groups.filter((g) => g.requires.includes(group.id)).map((g) => g.id)
    const reason = group.alongside
      ? 'alongside ' + group.alongside
      : !roots || roots.includes(group.id)
        ? 'selected'
        : 'required by ' + requiredBy.join(', ')
    console.log(`${i + 1}. ${group.id} · ${group.activate} · ${reason} · ${group.revision}`)
    if (group.start != null || group.end != null)
      console.log(`   window [${time(group.start)}, ${time(group.end)})`)
    if (group.requires.length) console.log('   requires', group.requires.join(', '))
    for (const asset of group.assets) console.log('   asset', asset.id, asset.hash, asset.size, 'bytes')
    for (const system of group.systems) console.log('   system', JSON.stringify(system))
  }
  const { rule, impulse, keepPercent } = plan.speed
  console.log(`Shared speed rule ${rule} · floor(min(1600, speed + ${impulse}) × ${keepPercent} / 100)`)
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      root: { type: 'string', multiple: true },
      out: { type: 'string' },
      target: { type: 'string' },
      inputs: { type: 'string' },
      format: { type: 'string' },
      at: { type: 'string' },
      capability: { type: 'string', multiple: true },
    },
  })
  if (values.help) return console.log(help)
  const [action, input] = positionals
  if (action === 'graph' && input && positionals.length === 2) return graph(input, values)
  if (values.format !== undefined || values.at !== undefined || values.capability) throw Error(help)
  if (action === 'systems' && positionals.length === 2)
    return console.log(JSON.stringify(await systems(input, values)))
  if (values.target !== undefined || values.inputs !== undefined) throw Error(help)
  if (
    !input ||
    positionals.length !== 2 ||
    !['check', 'build', 'explain', 'verify', 'effect'].includes(action)
  )
    throw Error(help)
  if (action === 'build' || action === 'effect') {
    if (!values.out) throw Error(action + ' requires --out <directory>')
  } else if (values.out !== undefined) throw Error('Use --out only with build or effect')
  if (action === 'effect') {
    if (values.root) throw Error('Effect compiles one standalone function without --root')
    return console.log(JSON.stringify(await effect(input, resolve(values.out))))
  }
  if (action === 'verify') {
    if (values.root) throw Error('Verify checks a complete release')
    const { head } = await readRelease(input)
    return console.log(JSON.stringify(head))
  }
  if (!/\.m?[jt]s$/.test(input) || /^[a-z]+:\/\//i.test(input))
    throw Error('Expected a trusted local JavaScript or TypeScript graph')
  const { compileGraph } = await import('./compiler.mjs')
  const compiled = await compileGraph(input, values.root ? { roots: values.root } : {})
  if (!verifyPlan(compiled.plan)) throw Error('Compiler returned an invalid plan')
  if (action === 'explain') return explain(compiled.plan, values.root)
  if (action === 'build') return console.log(JSON.stringify(await publish(resolve(values.out), compiled)))
  console.log('Checked', compiled.plan.groups.length, 'groups ·', compiled.plan.revision)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error('stream:', error.message)
    process.exitCode = 1
  }
}
