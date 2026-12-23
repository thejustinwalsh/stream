import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build } from 'esbuild'
import * as api from '@automata-pinata/stream'
import * as live from '@automata-pinata/stream/live'
import * as koota from 'koota'

test('the package root exposes Stream and the original Koota bindings together', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(manifest.exports), [
    '.',
    './live',
    './compiler',
    './asset-worker',
    './graph',
    './devtools',
    './inspector',
    './oxlint',
  ])
  assert.match(import.meta.resolve('@automata-pinata/stream/asset-worker'), /\/dist\/asset-worker\.js$/)
  for (const name of ['compileSystems', 'compileDependencies', 'digest', 'createInspector', 'startInspector'])
    assert.equal(name in api, false)
  for (const [name, value] of Object.entries(koota)) assert.equal(api[name], value, name)
  for (const name of ['stream', 'defineStream', 'Needs', 'Requires', 'Alongside', 'On', 'openRelease'])
    assert.equal(typeof api[name], 'function', name)
})

test('the lightweight entry shares the root application gate, scope, view and React binding', () => {
  for (const name of [
    'openApplication',
    'installAssetWorker',
    'createScope',
    'bindReact',
    'view',
    'defer',
    'readView',
  ]) {
    assert.equal(typeof live[name], 'function')
    assert.equal(live[name], api[name])
  }
  assert.equal('createTree' in live, false)
})

test('the lightweight entry bundles for a Worker without a Wasm engine or runtime packages', async () => {
  const { metafile, outputFiles } = await build({
    stdin: { contents: "export * from '@automata-pinata/stream/live'", resolveDir: import.meta.dirname },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    metafile: true,
  })
  assert.doesNotMatch(outputFiles[0].text, /\bWebAssembly\b/)
  for (const file of Object.keys(metafile.inputs)) assert.doesNotMatch(file, /node_modules/)
})
