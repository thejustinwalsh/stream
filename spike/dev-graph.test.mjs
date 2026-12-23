import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { graphFromRows, toDot } from '../devtools/graph.mjs'
import { readGraph } from '../devtools/offline.mjs'
import { projectTree } from './projection.mjs'

const run = promisify(execFile)
const cli = join(import.meta.dirname, 'cli.mjs')
const scrolling = join(import.meta.dirname, 'examples/scrolling.mjs')
const effects = join(import.meta.dirname, '../examples/effects.stream.ts')
const call = async (...args) => (await run(process.execPath, [cli, ...args], { env: {} })).stdout
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'stream-graph-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const variant = {
  capability: 'base@1',
  assets: [{ id: 'art', type: 'json', hash: 'b'.repeat(64), size: 7, url: 'https://private.invalid' }],
  data: { secret: 1, entry: '/private/module.js' },
}
const row = (id, options = {}) => ({
  id,
  parent: null,
  requires: [],
  available: true,
  variants: [variant],
  ...options,
})

test('graph mirrors projection while preserving authored structure and explaining transitive demand', () => {
  const rows = [
    row('ice', { requires: ['road'], start: 5, end: 10 }),
    row('race', { parent: 'ice' }),
    row('road', { variants: [{ ...variant, capability: 'new' }, variant] }),
    row('extra'),
    row('lost', { requires: ['absent'] }),
  ]
  const options = { capabilities: ['base@1'], now: 5, roots: ['race', 'missing', 'lost'], sequence: 4 }
  const graph = graphFromRows(rows, options)
  const projection = projectTree(rows, options)
  assert.equal(graph.revision, projection.revision)
  assert.equal(graph.nextChange, 10)
  assert.equal(graph.at, 5)
  assert.equal(graph.sequence, 4)
  assert.deepEqual(
    graph.nodes.map(({ id, order, demanded, reason }) => [id, order, demanded, reason]),
    [
      ['ice', 1, true, null],
      ['race', 2, true, null],
      ['road', 0, true, null],
      ['extra', 3, false, null],
      ['lost', null, true, 'missing'],
      ['absent', null, true, 'missing'],
      ['missing', null, true, 'missing'],
    ],
  )
  assert.deepEqual(graph.nodes[2].assets, projection.active[0].assets)
  assert.equal(graph.nodes[2].capability, 'base@1')
  assert.doesNotMatch(JSON.stringify(graph), /secret|entry|private|https:/)
  assert.match(toDot(graph), /"ice" -> "race" \[label="parent"\]/)
  assert.match(toDot(graph), /"road" -> "ice" \[label="requires"\]/)
  assert.equal(graphFromRows(rows).nodes[0].reason, 'scheduled')
  assert.equal(graphFromRows(rows, { now: 10 }).nodes[0].reason, 'expired')
})

test('invalid and cyclic branches remain bounded and do not pass unchecked fields into reports', () => {
  const rows = [
    row('a', { requires: ['b'] }),
    row('b', { requires: ['a'] }),
    row('c', { parent: { secret: 2 } }),
    row('https://private.invalid'),
    row('d', { variants: [{ ...variant, capability: 'https://private.invalid' }] }),
  ]
  const graph = graphFromRows(rows, { roots: 'a' })
  assert.deepEqual(
    graph.nodes.map((n) => n.reason),
    ['cycle', 'cycle', 'invalid', 'invalid', null],
  )
  assert.doesNotMatch(JSON.stringify(graph) + toDot(graph), /private|secret/)
  assert.throws(() => graphFromRows(rows, { roots: ['../unknown'] }), /Invalid root/)
})

test('static release graph pins the verified plan without requiring any asset objects', async (t) => {
  const out = await fixture(t)
  const head = JSON.parse(await call('build', scrolling, '--out', out))
  await rm(join(out, 'objects'), { recursive: true })
  const source = JSON.parse(await call('graph', scrolling, '--root', 'damping', '--root', 'missing'))
  const release = await readGraph(out, { roots: ['missing', 'damping'] })
  assert.deepEqual(source, release)
  assert.equal(source.revision, head.revision)
  assert.deepEqual(
    source.nodes.filter((node) => node.demanded).map((node) => node.id),
    ['data', 'damping', 'missing'],
  )
  const dot = join(out, 'scrolling.dot')
  assert.equal(await call('graph', out, '--format', 'dot', '--out', dot), '')
  assert.match(await readFile(dot, 'utf8'), /"chart" -> "highlight" \[label="alongside"/)
  await assert.rejects(call('graph', out, '--out', join(out, 'head.json')), /EEXIST/)
  await writeFile(join(out, 'plans', head.hash + '.json'), '{}')
  await assert.rejects(readGraph(out), /Content mismatch/)
})

test('system graph is identical to its verified release apart from sequence, without loading code', async (t) => {
  for (const target of ['wasm', 'js']) {
    const out = await fixture(t)
    const flags = ['--target', target, '--inputs', '{"amount":3,"double":false}']
    const options = ['--root', 'scale', '--at', '50', '--capability', 'esm.v1', '--capability', 'step.i32.v1']
    const source = JSON.parse(await call('graph', effects, ...flags, ...options))
    assert.equal(source.nodes[0].capability, target === 'wasm' ? 'step.i32.v1' : 'esm.v1')
    assert.equal(source.nodes[0].order, 1)
    assert.equal(source.nodes[1].demanded, true)
    assert.equal(source.nodes[2].demanded, false)
    assert.doesNotMatch(JSON.stringify(source), /entry|parameter|effects\//)
    const head = JSON.parse(await call('systems', effects, ...flags, '--out', out))
    if (target === 'js') await rm(join(out, 'effects'), { recursive: true })
    for (const name of await readdir(join(out, 'objects')))
      if (name !== head.snapshot.hash) await rm(join(out, 'objects', name))
    assert.deepEqual(JSON.parse(await call('graph', out, ...options)), { ...source, sequence: 1 })
    assert.equal((await readGraph(out, { capabilities: [] })).nodes[0].reason, 'unsupported')
    await writeFile(join(out, 'objects', head.snapshot.hash), 'invalid')
    await assert.rejects(readGraph(out), /integrity/)
  }
})

test('graph rejects side effects, remote sources and invalid options without writing output', async (t) => {
  const root = await fixture(t)
  const source = join(root, 'graph.ts')
  await writeFile(source, "throw Error('executed-author-code')\nexport default []")
  await assert.rejects(
    call('graph', source, '--out', join(root, 'result')),
    (error) => !error.stderr.includes('executed-author-code') && /stream\//.test(error.stderr),
  )
  assert.deepEqual(await readdir(root), ['graph.ts'])
  await assert.rejects(call('graph', 'https://example.invalid/graph.mjs'), /trusted local/)
  await assert.rejects(call('graph', scrolling, '--format', 'html'), /--format/)
  await assert.rejects(call('graph', scrolling, '--at', 'null'), /--at/)
  await assert.rejects(call('check', scrolling, '--at', '1'), /Stream ·/)
})
