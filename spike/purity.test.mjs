import { compileDependencies, compileGraph } from '../compiler.mjs'
import { Needs, defineStream, required, trait } from '@automata-pinata/stream'
import { createWorld } from 'koota/isolated'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const cli = join(import.meta.dirname, 'cli.mjs')
const api = '@automata-pinata/stream'

function graph(amount, helper = '') {
  return `import { defineStream, Impulse, trait, required } from '${api}'
${helper}
const Race = trait(required<{ laps: number }>())
const game = defineStream({ Race })
export default [game.feature(Race, Impulse({ amount: ${amount} }))]
`
}

async function project(t) {
  const directory = await mkdtemp(join(tmpdir(), 'stream-purity-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const out = join(directory, 'release')
  const source = join(directory, 'race.mts')
  const helper = join(directory, 'boost.ts')
  const marker = join(directory, 'unexpected-write')
  async function call(action) {
    const args = action === 'verify' ? [out] : [source]
    if (action === 'build') args.push('--out', out)
    const { stdout } = await run(process.execPath, [cli, action, ...args], { env: {}, timeout: 10000 })
    return stdout.trim()
  }
  async function reject(action, reason) {
    await assert.rejects(
      call(action),
      (error) => {
        assert.match(error.stderr, /stream\/pure-graph/, reason + '\n' + error.stderr)
        assert.match(error.stderr, /(?:race\.mts|boost\.ts):\d+:\d+/, reason + '\n' + error.stderr)
        return true
      },
      reason,
    )
  }
  const head = () => readFile(join(out, 'head.json'), 'utf8')
  return { source, helper, marker, call, reject, head }
}

test('direct traits compile across modules and keep wire IDs across a rename and a new world', async (t) => {
  const { source, helper } = await project(t)
  await writeFile(
    helper,
    `import { defineStream, trait, required } from '${api}'
    const Race = trait(required<{ laps: number }>())
    const Pilot = trait()
    export const game = defineStream({ Race, Pilot }, { scope: 'mode' })`,
  )
  await writeFile(
    source,
    `import { Requires } from '${api}'
    import { game as stream } from './boost.ts'
    export default [stream.feature(stream.Race, Requires(stream.Pilot)), stream.feature(stream.Pilot)]`,
  )
  assert.deepEqual(
    [...compileDependencies(source)],
    [
      ['mode.Race', ['mode.Pilot']],
      ['mode.Pilot', []],
    ],
  )
  const { plan, blobs } = await compileGraph(source)
  await writeFile(
    source,
    `import { defineStream, trait, required, Requires } from '${api}'
    export default function build() {
      const Pilot = trait()
      const Heat = trait(required<{ laps: number }>())
      const stream = defineStream({ Pilot, Heat }, { scope: 'mode', ids: { Heat: 'mode.Race' } })
      return [stream.feature(stream.Heat, Requires(stream.Pilot)), stream.feature(stream.Pilot)]
    }`,
  )
  assert.deepEqual((await compileGraph(source)).plan, plan)
  const stream = defineStream(
    { Pilot: trait(), Heat: trait(required()) },
    { scope: 'mode', ids: { Heat: 'mode.Race' } },
  )
  const world = createWorld()
  const session = await stream.connect(
    world,
    { plan, read: (hash) => blobs.get(hash) },
    {
      Heat: () => ({ laps: 3 }),
    },
  )
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(stream.Heat))
  await session.ready()
  session.nextHeat()
  assert.deepEqual(world.get(stream.Heat), { laps: 3 })
})

test('only registered trait fields are readable in pure graphs', async (t) => {
  const { source } = await project(t)
  const header = `import { trait, defineStream, Requires } from '${api}'
    const Race = trait()
    const Player = trait()
    const stream = defineStream({ Race, Player })
    const s = stream
    export default [s.feature(s.Race, Requires(`
  await writeFile(source, header + 's.Player))]')
  assert.deepEqual([...compileDependencies(source)], [['Race', ['Player']]])
  for (const read of [
    's.Missing',
    's.constructor',
    's.connect',
    's.id',
    's.feature',
    's.traits',
    's.Race.id',
    's.Race.name',
    "s['Race']",
    's.Race()',
    'Race.id',
    '({ Race }).Race',
  ]) {
    await writeFile(source, header + 'true ? s.Player : ' + read + '))]')
    assert.throws(() => compileDependencies(source), /stream\/pure-graph/, read)
  }
})

test('dependency compilation preserves authored Koota edges to separately built features', async (t) => {
  const { source, helper } = await project(t)
  await writeFile(
    helper,
    `
    import { trait } from 'koota'
    export const Race = trait()
    export const Start = trait()
    export const Road = trait()
  `,
  )
  await writeFile(
    source,
    `
    import { Race, Start, Road } from './boost.ts'
    import { defineStream, Requires } from '${api}'
    export default function graph({ id }) {
      const game = defineStream({ [id]: Race, start: Start, geometry: Road })
      return [game.feature(Race, Requires(Start), Requires(Road)), game.feature(Start)]
    }
  `,
  )
  const options = { inputs: { id: 'mode.race' } }
  assert.deepEqual(
    [...compileDependencies(source, options)],
    [
      ['mode.race', ['start', 'geometry']],
      ['start', []],
    ],
  )
  await assert.rejects(compileGraph(source, options), /Missing dependency/)
  assert.throws(() => compileDependencies(source, { inputs: { id: 'bad id' } }), /Invalid Stream identifier/)
})

test('dependency compilation rejects ambiguous or unsupported declarations without dropping fields', async (t) => {
  const { source } = await project(t)
  const header = `
    import { defineStream, trait, Requires, NextFrame, Alongside, Asset, On, Window, Effect } from '${api}'
    const A = trait()
    const B = trait()
    const { feature } = defineStream({ A, B })
  `
  for (const [features, reason] of [
    ['feature(A), feature(A)', /Duplicate feature/],
    ['feature(A, Requires(B), Requires(B))', /duplicate dependency/],
    ['feature(A, Requires(A))', /cycle/],
    ['feature(A, Requires(B)), feature(B, Requires(A))', /cycle/],
    ['feature(A, Requires(trait()))', /Unregistered/],
    ['feature(A, NextFrame)', /only Requires/],
    ['feature(A, Window({start: 1}))', /only Requires/],
    ['feature(A, Window({end: 5}))', /only Requires/],
    ['feature(A, Alongside(B))', /only Requires/],
    ['feature(A, On(B))', /only Requires/],
    ["feature(A, Asset({id: 'icon', source: Uint8Array.of(1)}))", /only Requires/],
    ['feature(A, Effect({step: (v: number, t: number, p: number): number => v}))', /only Requires/],
    ["{ id: 'A', activate: 'nextHeat', start: null, end: null, parts: [] }", /defineStream feature/],
    ['feature(A, true ? Requires(B) : Date.now())', /pure-graph/],
  ]) {
    await writeFile(source, header + 'export default [' + features + ']')
    assert.throws(() => compileDependencies(source), reason, features)
  }
})

test('a typed, imported pure helper lowers to the same plan as its literal result', async (t) => {
  const { source, helper, call } = await project(t)
  await writeFile(
    helper,
    `export function tune(speed: number): number {
    const half = Math.floor(speed / 2)
    return half < 0 ? 0 : Math.min(half, 75)
  }`,
  )
  await writeFile(source, graph('boost(147)', "import { tune as boost } from './boost.ts'"))
  const folded = JSON.parse(await call('build'))
  assert.match(await call('check'), new RegExp(folded.revision))
  assert.match(await call('explain'), /"amount":73/)
  await writeFile(source, graph('73'))
  assert.deepEqual(JSON.parse(await call('build')), folded)
  assert.deepEqual(JSON.parse(await call('verify')), folded)
})

test('unsupported graph logic cannot advance the last approved local head', async (t) => {
  const { source, call, reject, head } = await project(t)
  await writeFile(source, graph('73'))
  const good = JSON.parse(await call('build'))
  const before = await head()
  const cases = [
    ['clock', 'Date.now() % 100'],
    ['random', 'Math.floor(Math.random() * 100)'],
    ['mutable capture', 'next()', 'let n = 0; function next() { return ++n }'],
    ['parameter mutation', 'next(1)', 'function next(n: number) { n += 1; return n }'],
    ['shadowed math intrinsic', 'bad(1)', 'function bad(Math: number) { return Math.floor(75) }'],
    ['recursion', 'loop(2)', 'function loop(n: number): number { return n ? loop(n - 1) : 3 }'],
    ['unused effect branch', 'pick(1)', 'function pick(n: number) { return n ? 5 : Date.now() }'],
    ['higher-order call', 'apply(Math.floor)', 'function apply(f: (n: number) => number) { return f(2) }'],
    ['accessor', 'settings.amount', 'const settings = { get amount() { return 3 } }'],
    ['runtime trait ID', 'Race.id'],
  ]
  for (const [name, amount, helper] of cases) {
    await writeFile(source, graph(amount, helper))
    await reject('build', name)
    assert.equal(await head(), before, name)
  }
  assert.deepEqual(JSON.parse(await call('verify')), good)
})

test('check, explain and build inspect imported code without executing its side effects', async (t) => {
  const { source, helper, marker, call, reject, head } = await project(t)
  await writeFile(source, graph('73'))
  await call('build')
  const before = await head()
  await writeFile(
    helper,
    `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(marker)}, 'this should never execute')
export const boost = 6
`,
  )
  for (const declaration of ["import './boost.ts'", "import { boost } from './boost.ts'"]) {
    await writeFile(source, declaration + '\nexport default []')
    for (const action of ['check', 'explain', 'build']) {
      await reject(action, declaration)
      await assert.rejects(access(marker), { code: 'ENOENT' })
      assert.equal(await head(), before)
    }
  }
})

test('an input factory snapshots named values and never runs a getter or consumes a callback', async (t) => {
  const { source } = await project(t)
  await writeFile(
    source,
    `
    import { trait, defineStream, Asset } from '${api}'
    const Course = trait()
    export default function event({ id, bytes }) {
      const graph = defineStream({ [id]: Course })
      return [graph.feature(Course, Asset({ id: 'deck', source: bytes }))]
    }
  `,
  )
  const bytes = Uint8Array.of(1, 2, 3)
  const result = compileGraph(source, { inputs: { id: 'season', bytes } })
  bytes.fill(8)
  const { plan, blobs } = await result
  assert.equal(plan.groups[0].id, 'season')
  assert.deepEqual([...blobs.values()], [Uint8Array.of(1, 2, 3)])
  let ran = false
  const callback = () => {
    ran = true
  }
  await assert.rejects(
    compileGraph(source, {
      inputs: {
        id: 'event',
        get bytes() {
          callback()
          return bytes
        },
      },
    }),
    /scalar or byte/,
  )
  await assert.rejects(compileGraph(source, { inputs: { id: 'event', bytes: callback } }), /scalar or byte/)
  await assert.rejects(compileGraph(source, { inputs: { id: 'event' } }), /Missing graph input bytes/)
  await assert.rejects(compileGraph(source, { inputs: { id: '__proto__', bytes } }), /Invalid or duplicate/)
  assert.equal(ran, false)
})

test('all branches and reachable modules are inspected, even with lint suppressions', async (t) => {
  const { source, helper } = await project(t)
  for (const code of [
    'const a = () => fetch("https://example.invalid")',
    'const a = () => crypto.getRandomValues(1)',
    'const a = () => process.env.GAME',
    'const a = () => new Date()',
    'const a = async () => 5',
    'const a = () => import("./other.ts")',
    'const a = () => performance.now()',
    'const a = () => Math["random"]()',
    'const a = () => ({ get value(){return 1} })',
    'const a = () => {for (;;) {} return 1}',
    'const a = () => world.get(Race)',
    'const a = (x) => {x.value++;return 1}',
    'const a = () => 1; const b = a',
    'import { createWorld } from "@automata-pinata/stream"',
    'import { readFileSync as trait } from "node:fs"',
  ]) {
    await writeFile(source, '/* oxlint-disable stream/pure-graph */\n' + code + '\nexport default []')
    await assert.rejects(compileGraph(source), /stream\/pure-graph/, code)
  }
  await writeFile(
    source,
    `import { t } from './boost.ts'
    export const s=0
    export default [t]`,
  )
  await writeFile(helper, "import {s} from './race.mts'; export const t=s")
  await assert.rejects(compileGraph(source), /Circular graph import/)
})
