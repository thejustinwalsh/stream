// These are individual semantic edits to the shipped SDK. Keep the original
// fragment unique. A missing/duplicate match or broken test environment fails CI.
import { spawnSync } from 'node:child_process'
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { assetMutations } from './asset-mutations.mjs'

const groups = [
  ...assetMutations,
  [
    'dist/instances.js',
    ['tests/instances'],
    [
      ['lose-placement-ownership', 'world.get(entity, Token) === token', 'true'],
      ['ignore-placement-revision', 'entry?.revision !== revision', '!entry'],
    ],
  ],
  [
    'dist/trait-library.js',
    ['tests/trait-library'],
    [
      ['recreate-dynamic-trait', 'entries.get(id)?.type ?? (host', '(host'],
      ['allow-schema-drift', 'previous.signature !== signature', 'false'],
    ],
  ],
  [
    'spike/connection.mjs',
    ['spike/system-module'],
    [
      ['skip-output-precision', 'storedNumber(initial?.type, field)', 'field'],
      ['pick-ambiguous-system', 'if (matched !== undefined)', 'if (false)'],
      ['skip-host-binding', '            traits,', '            undefined,'],
    ],
  ],
  ['dist/koota.js', ['spike/failures'], [['lose-demand-error', 'report(error, key)', 'void error']]],
  [
    'dist/failures.js',
    ['spike/failures'],
    [['lose-observer-key', 'callback(error, key)', 'callback(error)']],
  ],
  [
    'dist/scope.js',
    ['tests/scope'],
    [
      ['skip-close', "if (entry.state.status !== 'ready')\n            throw cancelled();", 'return;'],
      ['duplicate-waiter', 'if (entry.waiter)', 'if (false)'],
      ['notify-on-identical', 'Object.is(entry.value, value)', 'false'],
      ['leak-loader', 'controller?.abort();', 'void controller;'],
      ['keep-removed', 'if (!next.has(key))', 'if (false)'],
      ['accept-duplicates', 'if (next.has(key))', 'if (false)'],
      ['notify-unsubscribed', 'if (!listeners.has(fn))', 'if (false)'],
    ],
  ],
  [
    'dist/react.js',
    ['tests/scope'],
    [
      ['suspend-installed', "'read' in source ? source : use(source)", 'use(source)'],
      ['drop-ssr-snapshot', 'live.read, getServerSnapshot', 'live.read, undefined'],
    ],
  ],
  [
    'dist/selection.js',
    ['tests/selection'],
    [
      ['wrong-reference', 'current.selection !== selection', 'false'],
      ['drop-required', 'if (!soft)\n                required.add(id);', 'if (false) required.add(id);'],
      ['defer-everything', 'if (!soft)\n                        return data;', 'if (false) return data;'],
    ],
  ],
  [
    'spike/connection.mjs',
    ['tests/selection', 'spike/connection'],
    [
      ['ignore-parent', '[node.parent, ...node.requires]', 'node.requires'],
      ['drop-host', '...mandatory, ...', '...'],
      ['load-cold-branches', 'wanted.has(active[i].id)', 'true'],
      ['cold-sibling-invalidates-request', 'return rows.filter((row) => scope.has(row?.id))', 'return rows'],
      ['allow-stale-clock', 'time < job.time', 'false'],
      ['extend-expired', 'time >= next', 'time > next'],
      [
        'allow-changed-tree',
        'bytes.length === job.version.length && bytes.every((v, i) => job.version[i] === v)',
        'true',
      ],
      ['ignore-host-veto', 'canActivate(job.plan, plan()) !== true', 'false'],
      ['allow-stale-approval', '!== true || !fresh(job)', '!== true'],
      ['drop-asset-copy', 'onFailure, copy: true', 'onFailure, copy: false'],
    ],
  ],
  [
    'spike/projection.mjs',
    ['spike/projection'],
    [
      ['reject-window-start', 'start > now', 'start >= now'],
      ['include-window-end', 'end <= now', 'end < now'],
      ['activate-revoked', 'if (!available)', 'if (false)'],
      ['forget-dependency-version', 'Array.from(deps, (dep) => revisions.get(dep))', '[]'],
    ],
  ],
  [
    'spike/objects.mjs',
    ['spike/objects'],
    [
      ['leak-reservations', 'reserved -= slot.size', 'reserved -= 0'],
      ['drop-shared-lease', 'if (--slot.refs) continue', '--slot.refs'],
    ],
  ],
  ['spike/objects.mjs', ['properties/budgets'], [['overbook', 'if (remaining < 0)', 'if (false)']]],
  [
    'spike/distribution.mjs',
    ['spike/distribution', 'properties/feed'],
    [
      ['reuse-sequence', 'next.sequence <= head.sequence', 'next.sequence < head.sequence'],
      ['always-snapshot', 'const patch = head &&', 'const patch = false &&'],
      ['share-mutable-feed-rows', 'structuredClone(verifiedRows)', 'verifiedRows'],
      ['repeat-feed-traversal', 'verifiedRows = candidate.rows', 'verifiedRows = undefined'],
    ],
  ],
  [
    'spike/match.mjs',
    ['properties/admission'],
    [
      ['admit-without-ready', 'ready.size !== players.size', 'false'],
      ['accept-old-round', 'receipt?.round !== match.offer.round', 'false'],
      ['accept-old-rules', 'receipt.digest !== match.digest', 'false'],
      ['early-start', 'now < match.offer.at', 'now <= match.offer.at - 2'],
      ['late-start', 'now >= match.until', 'now > match.until'],
      ['skip-departure', 'if (!started && players.has(id))', 'if (false)'],
      ['repeat-start', 'started = true', 'started = false'],
    ],
  ],
  [
    'dist/asset-pool.js',
    ['properties/budgets'],
    [['queue-overflow', 'occupied() >= size + maxQueued', 'occupied() > size + maxQueued']],
  ],
  ['dist/asset-pool.js', ['tests/asset-pool'], [['accept-late-worker', 'job.id !== data?.id', 'false']]],
]

const root = resolve('.')
const output = resolve(process.env.STREAM_MUTATION_REPORT ?? 'dist/mutations.json')
const work = await mkdtemp(join(root, 'dist', 'mutations-'))
const results = []
const seed = 20261220
const runs = 8
const run = (tests) => {
  const proc = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-isolation=none', ...tests.map((t) => t + '.test.mjs')],
    {
      cwd: work,
      encoding: 'utf8',
      timeout: 30000,
      // An infinite mutant cannot complete Node's graceful test shutdown.
      // A terminated child is invalid evidence and always fails the gate.
      killSignal: 'SIGKILL',
      env: { ...process.env, STREAM_PROPERTY_SEED: String(seed), STREAM_PROPERTY_RUNS: String(runs) },
    },
  )
  const tap = proc.stdout || ''
  const total = Number(tap.match(/^# tests (\d+)/m)?.[1])
  const assertions = tap
    .split(/^not ok /m)
    .slice(1)
    .filter((s) => s.includes('ERR_ASSERTION'))
    .map((s) => s.split('\n')[0])
  const valid = !proc.error && !!total && !proc.signal
  return {
    total,
    assertions,
    valid,
    status: proc.status,
    log: (proc.error?.message ?? '') + (proc.stderr ?? '') + tap,
  }
}

try {
  await cp('package.json', join(work, 'package.json'))
  await cp('compiler.mjs', join(work, 'compiler.mjs'))
  for (const dir of ['spike', 'dist', 'tests', 'properties', 'devtools']) {
    for (const file of await readdir(dir)) {
      if (!/\.(mjs|js)$/.test(file)) continue
      await cp(join(dir, file), join(work, dir, file))
    }
  }
  const ids = new Set()
  for (const [file, tests, edits] of groups) {
    const candidate = join(work, file)
    const source = await readFile(candidate, 'utf8')
    const clean = run(tests)
    if (!clean.valid || clean.status !== 0) throw Error('Invalid baseline ' + file + '\n' + clean.log)
    for (const [id, from, to] of edits) {
      if (ids.has(id) || from === to || source.split(from).length !== 2)
        throw Error('Review mutation site ' + id)
      ids.add(id)
      await writeFile(
        candidate,
        source.replace(from, () => to),
      )
      const result = run(tests)
      const verdict =
        !result.valid || clean.total !== result.total
          ? 'invalid'
          : result.status === 0
            ? 'survived'
            : result.status === 1 && result.assertions.length
              ? 'killed'
              : 'inconclusive'
      console.log(verdict, id)
      results.push({ id, file, tests, verdict, assertions: result.assertions })
      if (verdict !== 'killed') {
        process.exitCode = 1
        if (verdict !== 'survived') console.error(result.log.slice(-1400))
      }
    }
    await writeFile(candidate, source)
  }
  if (!results.length) throw Error('No mutation cases')
  const counts = { killed: 0, survived: 0, invalid: 0, inconclusive: 0 }
  for (const { verdict } of results) counts[verdict]++
  await writeFile(
    output,
    JSON.stringify({ ...counts, total: results.length, seed, runs, results }, null, 2) + '\n',
  )
  console.log(counts.killed + ' of ' + results.length + ' targeted mutations detected')
} finally {
  await rm(work, { recursive: true, force: true })
}
