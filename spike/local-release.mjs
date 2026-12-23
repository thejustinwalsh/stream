// Trusted local release metadata, shared by the CLI and the offline inspector.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { digest } from './plan.mjs'
import { objectIndex, parseHead } from './release.mjs'

export async function regular(path) {
  if (!(await lstat(path)).isFile()) throw Error('Expected a regular file at ' + path)
  return path
}

export async function checkedBytes(path, hash, signal) {
  const bytes = await readFile(await regular(path), { signal })
  signal?.throwIfAborted()
  if (digest(bytes) !== hash) throw Error('Content mismatch at ' + path)
  return bytes
}

export async function readHead(root) {
  return readFile(await regular(join(root, 'head.json')), 'utf8')
}

export async function readPlan(root, text) {
  const head = parseHead(text)
  const plan = JSON.parse(await checkedBytes(join(root, 'plans', head.hash + '.json'), head.hash))
  const sizes = objectIndex(head, plan)
  return { head, plan, sizes }
}
