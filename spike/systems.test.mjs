import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildTree,
  connectTree,
  createTree,
  encodeRelease,
  integerSteps,
  view,
} from '@automata-pinata/stream'
import { digest } from './plan.mjs'
import { compileSystems } from './systems.mjs'

function graph(name = 'snow.bin', type = 'bytes') {
  return `'use stream'
import snow from './${name}' with { type: '${type}' }
import {Asset,Effect,defineStream,trait} from '@automata-pinata/stream'
const Snow=trait()
const racing=defineStream({snow:Snow})
export default [racing.feature(Snow,
  Asset({id:'texture',source:snow}),
  Effect({parameter:7,step:(value:number,tick:number,amount:number):number=>(value+amount)|0})
)]`
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stream-edge-'))
  const file = join(dir, 'snow.stream.ts')
  const tree = createTree()
  t.after(async () => {
    tree.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(file, graph())
  return { file, tree, dir, asset: join(dir, 'snow.bin') }
}
const first = Buffer.from('EXTERNAL-SNOW-00000000000000000000000000000000000001')
const second = Buffer.from(first)
second[second.length - 1]++
for (const target of ['js', 'wasm']) {
  test(target + ' system stays byte-identical when its external asset changes', async (t) => {
    const { file, tree, dir, asset } = await fixture(t)
    await writeFile(asset, first)
    function publish(head) {
      const { specs, files } = compileSystems(file, { target })
      const build = buildTree(tree, specs)
      const variant = tree.rows()[0].variants[0]
      const code =
        target === 'js'
          ? Buffer.from(files.get(variant.data.entry))
          : Buffer.from(build.objects.get(variant.assets.find((a) => a.id === 'code').hash))
      const release = encodeRelease(build, head)
      return { build, code, release, texture: variant.assets.find((a) => a.id === 'texture') }
    }
    const initial = publish()
    assert.deepEqual(initial.texture, { id: 'texture', hash: digest(first), size: first.length })
    assert.ok(!initial.code.includes(first))
    assert.ok(!Buffer.from(initial.build.snapshot).includes(first))
    assert.deepEqual(Buffer.from(initial.release.files.get('objects/' + digest(first))), first)
    const replacement = join(dir, 'different.bin')
    await rename(asset, replacement)
    await writeFile(file, graph('different.bin'))
    const same = publish(initial.release.head)
    assert.equal(same.build.changed, false)
    assert.equal(same.release.files.size, 0)
    await writeFile(replacement, second)
    const next = publish(same.release.head)
    assert.deepEqual(next.code, initial.code)
    assert.equal(next.texture.hash, digest(second))
    assert.notEqual(next.texture.hash, initial.texture.hash)
    assert.deepEqual([...next.build.added.keys()], [next.texture.hash])
    assert.deepEqual(Buffer.from(next.release.files.get('objects/' + digest(second))), second)
    assert.equal(next.release.files.has('objects/' + digest(initial.code)), false)
    assert.ok(next.release.head.patch)
  })
}

test('generated Wasm and asset are demanded together and commit at a barrier', async (t) => {
  const { file, tree, asset } = await fixture(t)
  await writeFile(asset, first)
  const build = buildTree(tree, compileSystems(file, { target: 'wasm' }).specs)
  const calls = []
  const client = await connectTree(tree, {
    operations: integerSteps,
    read: async (hash) => {
      calls.push(hash)
      return build.objects.get(hash)
    },
  })
  try {
    assert.deepEqual(calls, [])
    assert.ok(await client.prepare(['snow']))
    assert.deepEqual(calls.sort(), [...build.objects.keys()].sort())
    assert.equal(client.step(3, 1), 3)
    assert.ok(client.commit())
    assert.equal(client.step(3, 1), 10)
    // Missing replacement leaves this heat's installed step alone.
    await writeFile(asset, second)
    buildTree(tree, compileSystems(file, { target: 'wasm' }).specs)
    await client.prepare(['snow'])
    assert.ok(calls.includes(digest(second)))
    assert.equal(client.step(3, 1), 10)
  } finally {
    await client.dispose()
  }
})

test('one Requires edit loads the hidden system and its asset through an unchanged view', async (t) => {
  const { file, tree, asset, dir } = await fixture(t)
  await writeFile(asset, first)
  await writeFile(join(dir, 'ice.bin'), second)
  async function publish(requires) {
    await writeFile(
      file,
      `'use stream'
import { Asset, Effect, Requires, defineStream, trait } from '@automata-pinata/stream'
import snow from './snow.bin' with { type: 'bytes' }
import ice from './ice.bin' with { type: 'bytes' }
const Snow = trait()
const Ice = trait()
const { feature } = defineStream({ snow: Snow, ice: Ice })
export default [
  feature(Ice, Asset({id:'surface',source:ice}),
    Effect({step:(speed:number,tick:number,amount:number):number=>speed>50?50:speed})),
  feature(Snow, ${requires} Asset({id:'texture',source:snow}),
    Effect({parameter:7,step:(speed:number,tick:number,amount:number):number=>(speed-amount)|0}))
]`,
    )
    return buildTree(tree, compileSystems(file, { target: 'wasm' }).specs)
  }
  let release = await publish('')
  const calls = []
  const client = await connectTree(tree, {
    operations: integerSteps,
    read: async (hash) => {
      calls.push(hash)
      return release.objects.get(hash)
    },
  })
  const race = view({ surface: 'snow' })
  try {
    const live = await client.request(race)
    assert.deepEqual(client.active(), ['snow'])
    assert.ok(calls.includes(digest(first)))
    assert.ok(!calls.includes(digest(second)))
    assert.equal(client.step(100, 1), 93)
    calls.length = 0
    release = await publish('Requires(Ice),')
    assert.ok(await client.prepare(race))
    assert.equal(client.step(100, 1), 93)
    const ice = tree.rows().find((row) => row.id === 'ice')
    assert.deepEqual(calls.sort(), ice.variants[0].assets.map((a) => a.hash).sort())
    assert.ok(calls.includes(digest(second)))
    assert.ok(client.commit())
    assert.deepEqual(client.active(), ['ice', 'snow'])
    assert.equal(client.step(100, 1), 43)
    assert.equal(await client.request(race), live)
    assert.deepEqual(Object.keys(live.read()), ['surface'])
    release = await publish('')
    assert.ok(await client.prepare(race))
    assert.ok(client.commit())
    assert.deepEqual(client.active(), ['snow'])
    assert.equal(client.step(100, 1), 93)
  } finally {
    await client.dispose()
  }
})

test('CLI writes content-addressed objects and external JS and rejects invalid assets', async (t) => {
  const { file, dir } = await fixture(t)
  const data = join(dir, 'scene.json')
  const payload = Buffer.from('{"theme":"winter"}')
  await writeFile(file, graph('scene.json', 'json'))
  await writeFile(data, payload)
  const out = join(dir, 'out')
  const head = JSON.parse(
    execFileSync(process.execPath, [
      join(import.meta.dirname, 'cli.mjs'),
      'systems',
      file,
      '--target',
      'js',
      '--out',
      out,
    ]),
  )
  assert.ok(head.snapshot.hash)
  assert.deepEqual(await readFile(join(out, 'objects', digest(payload))), payload)
  const { files } = compileSystems(file, { target: 'js' })
  const [entry] = files.keys()
  const js = await readFile(join(out, entry))
  assert.ok(entry.endsWith(digest(js) + '.js') && !js.includes(payload))
  await writeFile(data, '{broken')
  assert.throws(() => compileSystems(file, { target: 'js' }), /Invalid imported JSON/)
  for (const [name, type] of [
    ['evil.ts', 'bytes'],
    ['evil.wasm', 'bytes'],
    ['bad.png', 'module'],
    ['evil.json?raw', 'json'],
  ]) {
    await writeFile(file, graph(name, type))
    assert.throws(() => compileSystems(file, { target: 'js' }), /asset/)
  }
})
