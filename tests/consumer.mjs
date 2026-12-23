// Install a real tarball outside the monorepo. No workspace resolution,
// source .ts imports or postinstall build should be required by a consumer.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const source = `'use stream'
import { Effect, defineStream, trait } from '@automata-pinata/stream'
const Track = trait()
const game = defineStream({ Track })
export default [game.feature(Track, Effect({
  output: 'speed',
  parameter: 3,
  step: (value: number, tick: number, amount: number): number => (value + amount) | 0,
}))]
`
const sky = `'use stream'
import { defineStream, System, trait } from '@automata-pinata/stream'
const world = defineStream({ Sky: trait({ phase: 0, illuminated: false }) })
export default [world.feature(world.Sky, System((input: {frame: {time:number} | null}) => ({
  phase: input.frame ? input.frame.time : 0,
  illuminated: true,
})))]
`
const dependencies = `
import { defineStream, Requires, trait } from '@automata-pinata/stream'
const Track = trait()
const Road = trait()
const { feature } = defineStream({ Track, Road })
export default [feature(Track, Requires(Road))]
`
const main = `
import { buildTree, connectTree, createTree, createTraitLibrary, createInstances, defineStream, integerSteps, trait } from '@automata-pinata/stream'
import { createScope, defer, openApplication, readView, view, type ApplicationProjection } from '@automata-pinata/stream/live'
import { compileDependencies, compileSystems, digest, readGraph, nativeGroup } from '@automata-pinata/stream/compiler'
import { graphFromRows, toDot } from '@automata-pinata/stream/graph'
import { createInspector } from '@automata-pinata/stream/devtools'
import { startInspector, previewGraph } from '@automata-pinata/stream/inspector'
import * as koota from 'koota'

if (trait !== koota.trait || typeof nativeGroup !== 'function') throw Error('Unexpected SDK exports')
const edges: Map<string, string[]> = compileDependencies('dependencies.stream.ts')
if (edges.get('Track')?.[0] !== 'Road') throw Error('Missing dependency')
const graphics = createTree()
const system = compileSystems('sky.stream.ts',{target:'module'})
const skyBuild = buildTree(graphics,system.specs)
const skyReader = await connectTree(graphics,{
  library:createTraitLibrary(), modules:true, operations:{}, roots:['Sky'],
  read:async hash=>skyBuild.objects.get(hash)!,
})
const engine = koota.createWorld()
const entities = createInstances(engine)
try {
  if(!await skyReader.prepare() || !skyReader.commit()) throw Error('Missing sky')
  entities.replace(skyReader.placements())
  const Sky = skyReader.component('Sky')
  const entity = entities.get('Sky')
  if(!Sky || entity===undefined || !engine.has(entity,Sky))throw Error('Missing dynamic component')
  const output=skyReader.run(Sky,{time:3})
  if(!output || typeof output!=='object'|| !('phase' in output) ||output.phase!==3)throw Error('Bad sky system')
}finally{
  entities.dispose()
  engine.destroy()
  await skyReader.dispose()
  graphics.dispose()
}
const html = new TextEncoder().encode('shell')
const app: ApplicationProjection = {
  schema: 1, state: digest('state'),
  files: { 'index.html': { hash: digest(html), size: html.length, imports: [], lazy: [], peers: [] } }
}
await openApplication(app).verify('index.html', html.buffer)
const tree = createTree()
const { specs } = compileSystems('rules.stream.ts', {target:'wasm'})
const build = buildTree(tree, specs)
const Track = trait({ parameter: 0 })
const details = view({ track: Track })
const selection = view({ details, bonus: defer('Bonus') })
const runtime = await connectTree(tree, {
  traits: defineStream({ Track }).traits,
  operations: integerSteps,
  read: async hash => build.objects.get(hash)!,
})
const observer = createInspector()
const local = await startInspector()
const scope = createScope<string, number>()
try {
  const graph = await readGraph('release')
  if (graph.revision !== graphFromRows(tree.rows()).revision || !toDot(graph).includes('Track'))
    throw Error('Graph mismatch')
  if (!await runtime.prepare(selection) || !runtime.commit()) throw Error('Track unavailable')
  const live = await runtime.request(selection)
  const state = runtime.peek(selection)
  if (state.status !== 'ready' || state.live !== live) throw Error('Inconsistent live view')
  const { details: ref, bonus } = live.read()
  if (readView(details, ref).track.parameter !== 3 || bonus.status !== 'unavailable')
    throw Error('Wrong selection')
  const speed = scope.request('speed')
  scope.publish('speed', runtime.step(4,1,'speed'))
  if ((await speed).read() !== 7) throw Error('Wrong output')
  observer.connection('test',runtime)
  local.publish(observer.snapshot())
  previewGraph(local,graph)
  if (!(await (await fetch(local.url)).text()).includes('Stream Inspector')) throw Error('Missing UI')
} finally {
  scope.dispose()
  observer.dispose()
  await local.close()
  await runtime.dispose()
  tree.dispose()
}
`

test('clean tar consumer can type-check, publish, execute and inspect a checked system', async (t) => {
  const root = resolve(import.meta.dirname, '..')
  const cwd = await mkdtemp(join(tmpdir(), 'stream-consumer-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const run = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 90_000 })
  const [tar] = JSON.parse(run('npm', ['pack', root, '--json', '--ignore-scripts']))
  assert.ok(!tar.files.some(({ path }) => path.includes('.test.') || path.startsWith('src/')))
  assert.ok(tar.files.some(({ path }) => path === 'dist/asset-worker.js'))
  assert.ok(tar.files.some(({ path }) => path === 'dist/live.js'))
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    './' + tar.filename,
  ])
  const bin = (name) => join(cwd, 'node_modules', '.bin', name)
  for (const name of ['stream', 'stream-inspect', 'stream-mcp'])
    assert.ok((await readFile(bin(name), 'utf8')).startsWith('#!/usr/bin/env node'))
  await writeFile(join(cwd, 'sky.stream.ts'), sky)
  await writeFile(join(cwd, 'rules.stream.ts'), source)
  await writeFile(join(cwd, 'dependencies.stream.ts'), dependencies)
  await writeFile(join(cwd, 'main.ts'), main)
  const tsc = fileURLToPath(new URL('bin/tsc', import.meta.resolve('typescript/package.json')))
  run(process.execPath, [
    tsc,
    '--strict',
    '--target',
    'es2022',
    '--module',
    'nodenext',
    '--noEmit',
    'main.ts',
    'rules.stream.ts',
    'dependencies.stream.ts',
    'sky.stream.ts',
  ])
  run(bin('stream'), ['systems', 'sky.stream.ts', '--target', 'module', '--out', 'graphics'])
  run(bin('stream'), ['systems', 'rules.stream.ts', '--target', 'wasm', '--out', 'release'])
  const graph = JSON.parse(run(bin('stream'), ['graph', 'release']))
  assert.equal(graph.nodes[0].output, 'speed')
  run(process.execPath, ['main.ts'])
})
