import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { openRelease, readRelease } from './cli.mjs'
import { digest } from './index.mjs'
import { compileStep } from './steps.mjs'

const runner = promisify(execFile)
const cli = join(import.meta.dirname, 'cli.mjs')
const scrolling = join(import.meta.dirname, 'examples/scrolling.mjs')
const call = async (...args) => (await runner(process.execPath, [cli, ...args], { env: {} })).stdout.trim()

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'stream-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'game.mjs')
  const out = join(root, 'preview')
  const module = new URL('./index.mjs', import.meta.url).href
  const declare = (body) =>
    writeFile(
      source,
      `import { game, feature, requires, asset } from '${module}'\nexport default game(${body})`,
    )
  const build = async (...flags) => JSON.parse(await call('build', source, '--out', out, ...flags))
  return { source, out, declare, build, effect: join(root, 'effect.ts') }
}

const sample = `// Standalone TypeScript effect
export default function example(value: number, tick: number, parameter: number): number {
  return tick >>> 0 < 3 ? (value + Math.imul(parameter, 2)) | 0 : value
}`

test('effect builds standalone JS and restricted Wasm from one checked TypeScript function', async (t) => {
  const { effect, out } = await fixture(t)
  await writeFile(effect, sample)
  await mkdir(out)
  const build = async (directory) => JSON.parse(await call('effect', effect, '--out', directory))
  const index = await build(out)
  assert.deepEqual((await readdir(out)).sort(), ['index.json', 'step.mjs', 'step.wasm'])
  assert.deepEqual(JSON.parse(await readFile(join(out, 'index.json'))), index)
  const wasm = await readFile(join(out, 'step.wasm'))
  const js = await readFile(join(out, 'step.mjs'))
  assert.deepEqual(index, {
    schema: 1,
    capability: 'step.i32.v1',
    files: {
      'step.wasm': { sha256: digest(wasm), size: wasm.length },
      'step.mjs': { sha256: digest(js), size: js.length },
    },
  })
  assert.doesNotMatch(js.toString(), /Standalone|: number|\b(import|eval)\b/)
  const { default: reference } = await import(join(out, 'step.mjs'))
  const step = compileStep(wasm, 3)
  for (const [value, tick, expected] of [
    [10, 0, 16],
    [10, -1, 10],
    [2147483647, 2, -2147483643],
  ]) {
    assert.equal(reference(value, tick, 3), expected)
    assert.equal(step(value, tick), expected)
  }
  assert.deepEqual(await build(join(out, 'new', 'nested')), index)
})

test('effect rejects unsupported code and invalid options before creating any output', async (t) => {
  const { effect, out } = await fixture(t)
  const build = (...args) => call('effect', effect, '--out', out, ...args)
  await assert.rejects(call('effect', effect), /requires --out/)
  await assert.rejects(build('--root', 'road'), /without --root/)
  await assert.rejects(call('effect', 'https://invalid.example/step.ts', '--out', out), /trusted local/)
  await writeFile(effect, 'import "./missing.ts"\n' + sample)
  await assert.rejects(build(), /effect\.ts:\d+:\d+ stream\/effect:/)
  await writeFile(effect, sample.replace('Math.imul(parameter, 2)', 'eval("1")'))
  await assert.rejects(build(), /effect\.ts:3:\d+ stream\/effect: Only Math.imul/)
  await assert.rejects(readdir(out), { code: 'ENOENT' })
})

test('effect never overwrites files or follows an output symlink', async (t) => {
  const { effect, out } = await fixture(t)
  await writeFile(effect, sample)
  await mkdir(out)
  const alias = out + '-alias'
  await symlink(out, alias, 'dir')
  await assert.rejects(call('effect', effect, '--out', alias), /empty directory/)
  await writeFile(join(out, 'step.mjs'), 'keep this')
  await assert.rejects(call('effect', effect, '--out', out), /empty directory/)
  assert.deepEqual(await readdir(out), ['step.mjs'])
  assert.equal(await readFile(join(out, 'step.mjs'), 'utf8'), 'keep this')
})

test('explain follows the selected feature, and check validates the whole chart by default', async () => {
  assert.match(await call('--help'), /trusted local/)
  assert.match(await call('check', scrolling), /Checked 5 groups/)
  const report = await call('explain', scrolling, '--root', 'damping')
  assert.match(report, /1\. data · nextHeat · required by damping/)
  assert.match(report, /asset axis [a-f0-9]{64}/)
  assert.match(report, /2\. damping · nextHeat · selected/)
  assert.match(report, /speed-v1 · floor\(min\(1600, speed \+ 0\) × 90 \/ 100\)/)
  assert.doesNotMatch(report, /highlight|ink/)
  await assert.rejects(call('check', scrolling, '--root', 'missing'), /Missing dependency/)
})

test('explain presents UTC windows including an open end, without choosing a wall clock', async (t) => {
  const { source, declare } = await fixture(t)
  await declare("feature('ice',{ start: 0, end: 60000 }), feature('steam',{ start: 60000 })")
  const output = await call('explain', source)
  assert.ok(output.includes('window [1970-01-01T00:00:00.000Z, 1970-01-01T00:01:00.000Z)'))
  assert.ok(output.includes('window [1970-01-01T00:01:00.000Z, unbounded)'))
})

test('build rejects remote sources and preserves unrelated output', async (t) => {
  const { source, out, declare, build } = await fixture(t)
  await declare("feature('road')")
  const before = await build()
  await assert.rejects(call('build', source), /requires --out/)
  await assert.rejects(call('build', 'https://invalid.example/test.mjs', '--out', out), /trusted local/)
  const pointer = join(out, 'head.json')
  const foreign = JSON.stringify({ revision: before.revision, hash: '../not-a-plan' })
  await writeFile(pointer, foreign)
  await assert.rejects(build(), /Invalid Stream head/)
  await assert.rejects(call('verify', out), /Invalid Stream head/)
  assert.equal(await readFile(pointer, 'utf8'), foreign)
})

test('lazy reads pin a revision, honor cancellation and verify only requested assets', async (t) => {
  const { out, declare, build } = await fixture(t)
  await declare(
    "feature('road',asset('deck',Uint8Array.of(1))), feature('snow',asset('flake',Uint8Array.of(2)))",
  )
  await build()
  const deck = digest(Uint8Array.of(1))
  const flake = digest(Uint8Array.of(2))
  await rm(join(out, 'objects', flake))
  const { read } = await openRelease(out)
  await assert.rejects(read(flake), /ENOENT/)
  await assert.rejects(read(deck, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(await read(deck), Buffer.of(1))
  await declare("feature('road',asset('deck',Uint8Array.of(3)))")
  await build()
  const later = await openRelease(out)
  await assert.rejects(read(digest(Uint8Array.of(3))), /Unknown asset/)
  await assert.rejects(later.read(deck), /Unknown asset/)
  assert.deepEqual(await read(deck), Buffer.of(1))
  await writeFile(join(out, 'objects', deck), Buffer.of(2))
  await assert.rejects(read(deck), /Content mismatch/)
})

test('build is deterministic across source order, deduplicates files and leaves out inactive assets', async (t) => {
  const { source, out, declare, build } = await fixture(t)
  const road = "feature('road', asset('deck', Uint8Array.of(1)), asset('wall', Uint8Array.of(1)))"
  const ice = "feature('ice', requires('road'))"
  const lamp = "feature('lamp',asset('glow', Uint8Array.of(2)))"
  await declare([road, ice, lamp].join(','))
  const first = await build('--root', 'ice')
  await declare([ice, lamp, road].join(','))
  assert.deepEqual(await build('--root', 'ice'), first)
  await writeFile(source, "throw Error('The game should not execute on verification')")
  assert.deepEqual(JSON.parse(await call('verify', out)), first)
  const { plan, blobs } = await readRelease(out)
  assert.deepEqual(
    plan.groups.map((g) => g.id),
    ['road', 'ice'],
  )
  assert.equal(blobs.size, 1)
  assert.deepEqual(await readdir(join(out, 'objects')), [digest(Uint8Array.of(1))])
  assert.deepEqual(await readdir(join(out, 'plans')), [first.hash + '.json'])
  assert.deepEqual((await readdir(out)).sort(), ['head.json', 'objects', 'plans'])
})

test('compile failures and immutable file collisions preserve the last verified head', async (t) => {
  const { source, out, declare, build } = await fixture(t)
  await declare("feature('road',asset('deck',Uint8Array.of(1)))")
  const before = await build()
  await writeFile(source, 'export const ignored=1')
  await assert.rejects(build(), /Missing default/)
  await declare("feature('ice',requires('road'))")
  await assert.rejects(build(), /Missing dependency/)
  await declare("feature('road',asset('deck',Uint8Array.of(2)))")
  const blocked = join(out, 'objects', digest(Uint8Array.of(2)))
  await writeFile(blocked, 'corrupt')
  await assert.rejects(build(), /Content mismatch/)
  assert.equal(await readFile(blocked, 'utf8'), 'corrupt')
  assert.deepEqual((await readRelease(out)).head, before)
  await writeFile(join(out, 'objects', digest(Uint8Array.of(1))), 'broken')
  await assert.rejects(call('verify', out), /Content mismatch/)
})
