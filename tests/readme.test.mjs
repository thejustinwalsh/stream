import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'

test('README walkthrough runs with the particle feature checked into examples', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8')
  const [graph, connect, run] = [...readme.matchAll(/```ts\n([\s\S]+?)\n```/g)].map((match) => match[1])
  assert.equal(graph, (await readFile(new URL('../examples/glow.stream.ts', import.meta.url), 'utf8')).trim())
  const host = (await readFile(new URL('../examples/emitters.ts', import.meta.url), 'utf8')).trim()
  assert.equal(connect + '\n\n' + run, host)
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--input-type=module-typescript', '--eval', connect + '\n' + run],
    { cwd: new URL('../examples/', import.meta.url) },
  )
  assert.deepEqual(stdout.trim().split(/\r?\n/), ['165 75', '0 2'])
})
