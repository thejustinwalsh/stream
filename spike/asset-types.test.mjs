import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { compileGraph } from './compiler.mjs'
import { asset, compile, feature, verifyPlan } from './index.mjs'
import { digest } from './plan.mjs'
import { projectTree } from './projection.mjs'
import { compileSystems } from './systems.mjs'
import { buildTree } from './tree-build.mjs'
import { createTree } from './tree.mjs'

const bytes = new TextEncoder().encode('[42]')
const hash = digest(bytes)
const options = { capabilities: ['esm.v1'], now: 0 }

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-types-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'same.json'), bytes)
  return join(dir, 'graph.stream.ts')
}

for (const edge of ['import', 'URL']) {
  test('both compilers enforce approved directories and file types on ' + edge + ' assets', async (t) => {
    const root = dirname(await fixture(t))
    const dir = join(root, 'source')
    const assets = join(root, 'source-data')
    await mkdir(dir)
    await mkdir(assets)
    await writeFile(join(assets, 'image.bin'), bytes)
    await writeFile(join(dir, 'script.ts'), bytes)
    await writeFile(join(dir, '.env'), 'fixture')
    await symlink(assets, join(dir, 'linked'), 'dir')
    await symlink(join(dir, 'script.ts'), join(dir, 'alias.bin'))
    const entry = join(dir, 'graph.stream.ts')
    async function graph(file, effect = false) {
      const binding =
        edge === 'import'
          ? "import image from '" + file + "' with {type:'bytes'}"
          : "const image = new URL('" + file + "',import.meta.url)"
      await writeFile(
        entry,
        binding +
          `
        import { Asset, Effect, trait, defineStream } from '@automata-pinata/stream'
        const Car = trait()
        const game = defineStream({Car})
        export default [game.feature(Car, Asset({id:'texture',source:image})
      ` +
          (effect ? ',Effect({step:(x:number,t:number,p:number):number=>x})' : '') +
          ')]',
      )
    }
    for (const file of [
      '../source-data/image.bin',
      './linked/image.bin',
      './alias.bin',
      './script.ts',
      './.env',
      './image.bin?raw',
    ]) {
      await graph(file)
      await assert.rejects(compileGraph(entry), /asset/)
      await graph(file, true)
      assert.throws(() => compileSystems(entry, { target: 'wasm' }), /asset/)
    }
    const options = { assetRoots: [assets] }
    await graph('../source-data/image.bin')
    assert.ok((await compileGraph(entry, options)).blobs.has(hash))
    await graph('../source-data/image.bin', true)
    const { specs } = compileSystems(entry, { ...options, target: 'js' })
    assert.deepEqual(specs[0].variants[0].assets[0].bytes, bytes)
  })
}

test('one file keeps distinct import types through aliases, helpers and both compilers', async (t) => {
  const path = await fixture(t)
  const source = `
    import a from './same.json' with {type:'json'}
    import b from './same.json' with {type:'bytes'}
    import c from './same.json' with {type:'f32'}
    import d from './same.json' with {type:'vehicle.v1'}
    import {Asset, Effect, trait, defineStream} from '@automata-pinata/stream'
    const Car = trait()
    const game = defineStream({Car})
    const alias = c
    function slot(id, source) { return Asset({id, source}) }
    export default [game.feature(Car,
      slot('a', a), slot('b', b), slot('c', alias), slot('d', d),
      Asset({id:'e', source:a, type:'text'}),
      Asset({id:'f', source:b, type:'image'}),
      Asset({id:'g', source:c, type:'bytes'})
  `
  await writeFile(path, source + ')]')
  const { plan, blobs } = await compileGraph(path)
  const files = plan.groups[0].assets
  assert.ok(verifyPlan(plan))
  assert.deepEqual([...blobs], [[hash, bytes]])
  assert.deepEqual(
    files.map((f) => f.type),
    ['json', undefined, 'f32', 'vehicle.v1', 'text', 'image', undefined],
  )
  assert.deepEqual(files[1], { id: 'b', hash, size: bytes.length })
  const tree = createTree()
  t.after(() => tree.dispose())
  await writeFile(path, source + ', Effect({step:(v:number,t:number,p:number):number=>(v+p)|0}))]')
  const { specs } = compileSystems(path, { target: 'js' })
  const { objects } = buildTree(tree, specs)
  assert.deepEqual([...objects], [[hash, bytes]])
  assert.deepEqual(projectTree(tree.rows(), options).active[0].assets, files)
})

test('changing only type advances revisions without uploading bytes again', async (t) => {
  const tree = createTree()
  t.after(() => tree.dispose())
  const build = (type) =>
    buildTree(tree, [
      {
        id: 'car',
        variants: [{ capability: 'esm.v1', data: null, assets: [{ id: 'model', bytes, type }] }],
      },
    ])
  const revision = () => projectTree(tree.rows(), options).revision
  build()
  const raw = revision()
  assert.equal(build('bytes').changed, false)
  assert.equal(build('text').added.size, 0)
  const text = revision()
  assert.notEqual(text, raw)
  assert.equal(build('json').added.size, 0)
  assert.notEqual(revision(), text)
  const plan = async (type) => (await compile([feature('car', asset('model', bytes, type))])).plan
  assert.deepEqual(await plan('bytes'), await plan())
  const typed = await plan('text')
  assert.notEqual(typed.revision, (await plan('json')).revision)
  typed.groups[0].assets[0].type = 'json'
  assert.equal(verifyPlan(typed), false)
  for (const type of ['module', 'bad/type', '', null, 3]) {
    assert.throws(() => build(type))
    await assert.rejects(plan(type))
  }
})

test('asset imports remain opaque to graph code', async (t) => {
  const path = await fixture(t)
  for (const expr of ['data[0]', 'data.length', 'data + 1']) {
    await writeFile(path, "import data from './same.json' with {type:'f32'}\nexport default " + expr)
    await assert.rejects(compileGraph(path), /stream\/pure-graph/)
  }
})
