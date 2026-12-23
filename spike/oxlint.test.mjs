import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const binary = fileURLToPath(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')))

test('Oxlint enforces graph purity on marked modules and leaves host adapters alone', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stream-lint-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const config = {
    jsPlugins: [fileURLToPath(import.meta.resolve('@automata-pinata/stream/oxlint'))],
    rules: { 'stream/pure-graph': 'error' },
  }
  await writeFile(join(dir, '.oxlintrc.json'), JSON.stringify(config))
  const marker = join(dir, 'should-never-exist')
  const files = {
    'host.mjs': "// 'use stream' is only documentation here\nexport const clock = () => Date.now()",
    'pure.stream.ts': `import { trait, defineStream } from '@automata-pinata/stream'
      const Race = trait()
      const racing = defineStream({ Race })
      export default [racing.feature(Race)]`,
    'clock.js': "// Event\n'use stream'\nexport default [Date.now()]",
    'random.stream.mts': 'export default [Math.random()]',
    'arrow.ts': "export const score = () => { 'use stream'; return Date.now() }",
    'second.ts': "export function score() { 'use strict'; 'use stream'; return Math.random() }",
    'checked.ts': "export function score(n: number) { 'use strict'; 'use stream'; return n }",
    'effect.stream.mjs': `import { writeFileSync } from 'node:fs'
      writeFileSync(${JSON.stringify(marker)}, 'ran')
      export default []`,
    'helper.ts': 'export const value = Date.now()',
    'import.stream.js': "import { value } from './helper.ts'\nexport default [value]",
  }
  for (const [file, source] of Object.entries(files)) await writeFile(join(dir, file), source)
  const result = await run(process.execPath, [binary, '-f', 'json', '.'], { cwd: dir }).catch(
    (error) => error,
  )
  assert.equal(result.code, 1, result.stderr || result.stdout)
  assert.equal(existsSync(marker), false)
  const report = JSON.parse(result.stdout)
  assert.equal(report.number_of_files, Object.keys(files).length)
  const diagnostics = new Map(report.diagnostics.map((item) => [basename(item.filename), item]))
  assert.deepEqual([...diagnostics.keys()].sort(), [
    'arrow.ts',
    'clock.js',
    'effect.stream.mjs',
    'import.stream.js',
    'random.stream.mts',
    'second.ts',
  ])
  for (const diagnostic of report.diagnostics) {
    assert.equal(diagnostic.code, 'stream(pure-graph)')
    assert.equal(diagnostic.severity, 'error')
  }
  const span = diagnostics.get('clock.js').labels[0].span
  assert.equal(span.line, 3)
  assert.ok(span.column > 1)
  assert.ok(span.length > 0)
  assert.match(diagnostics.get('import.stream.js').message, /helper\.ts:1:\d+/)
})
