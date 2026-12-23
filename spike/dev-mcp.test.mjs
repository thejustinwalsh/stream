import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { graphFromRows } from '../devtools/graph.mjs'

const script = join(import.meta.dirname, '../devtools/mcp.mjs')
const version = 'a'.repeat(64)
const row = (id, overrides = {}) => ({
  id,
  parent: null,
  available: true,
  requires: [],
  variants: [{ capability: 'base', data: 1, assets: [] }],
  ...overrides,
})
const graph = graphFromRows(
  [
    row('floor', { start: 45 }),
    row('track', { parent: 'floor' }),
    row('race', { requires: ['track'] }),
    row('bonus'),
  ],
  { now: 42, roots: ['race'] },
)
const session = {
  id: 'pilot-1',
  name: 'Test',
  graph,
  online: true,
  updatedAt: 45,
  connections: [
    {
      name: 'race',
      active: ['race'],
      staged: ['bonus'],
      revision: version,
      stagedRevision: graph.revision,
      activeVersions: { race: version },
      blocked: [
        { id: 'race', reason: 'dependency' },
        { id: 'track', reason: 'delivery' },
      ],
      stats: { bytes: 7, objects: 1, running: 2, queued: 1 },
    },
  ],
  worlds: [
    { id: 'road', state: 'detail', distance: 0 },
    { id: 'snow', state: 'proxy', distance: 77 },
  ],
  events: [
    { at: 40, kind: 'join' },
    { at: 41, kind: 'read', id: 'track' },
    { at: 42, kind: 'read', id: 'floor' },
  ],
  metrics: { fps: 59 },
}

async function launch(t, ...args) {
  const cwd = await mkdtemp(join(tmpdir(), 'stream-mcp-'))
  const client = new Client({ name: 'stream-tests', version: '1' })
  t.after(async () => {
    await client.close()
    await rm(cwd, { recursive: true, force: true })
  })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [script, ...args], cwd }))
  const { tools } = await client.listTools()
  assert.ok(
    tools.every((tool) => tool.annotations.readOnlyHint && tool.annotations.destructiveHint === false),
  )
  const call = (name, args = {}) => client.callTool({ name: 'stream_' + name, arguments: args })
  async function read(name, args) {
    const result = await call(name, args)
    assert.ok(!result.isError && result.structuredContent, name)
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    return result.structuredContent
  }
  return { cwd, names: tools.map((tool) => tool.name).sort(), call, read }
}

async function service(t) {
  const local = {
    token: randomBytes(32).toString('hex'),
    calls: [],
    data: { schema: 1, now: 48, sessions: [session] },
    send(response) {
      response.end(JSON.stringify(local.data))
    },
  }
  const server = createServer((request, response) => {
    local.calls.push([request.method, request.url, request.headers.authorization === 'Bearer ' + local.token])
    local.send(response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  local.port = server.address().port
  return local
}

test('stdio exposes graph explanations and independent active, staged and resident state over authenticated GETs', async (t) => {
  const local = await service(t)
  const { cwd, names, read, call } = await launch(t)
  assert.deepEqual(names, [
    'stream_events',
    'stream_sessions',
    'stream_snapshot',
    'stream_why',
    'stream_worlds',
  ])
  await mkdir(join(cwd, 'artifacts'))
  const file = join(cwd, 'artifacts/.env.stream-dev')
  const rotate = () => writeFile(file, JSON.stringify({ port: local.port, token: local.token }))
  await rotate()
  assert.equal((await read('sessions')).sessions[0].id, session.id)
  local.token = randomBytes(32).toString('hex')
  await rotate()
  const overview = await read('snapshot', { limit: 2 })
  assert.deepEqual(overview.metrics, session.metrics)
  assert.equal(overview.connections[0].stats.bytes, 7)
  assert.equal(overview.nextOffset, 2)
  assert.equal(overview.blocked, 3)
  const explanation = await read('why', { id: 'race' })
  assert.deepEqual(explanation.blockers.rows, [
    { id: 'floor', reason: 'scheduled', path: ['race', 'track', 'floor'] },
  ])
  const [activation] = explanation.activation
  assert.equal(activation.active, true)
  assert.equal(activation.activeVersion, version)
  assert.equal(activation.staged, false)
  assert.deepEqual(activation.blockers.rows, [{ id: 'track', reason: 'delivery', path: ['race', 'track'] }])
  assert.equal((await call('why', { id: 'missing' })).isError, true)
  const worlds = await read('worlds', { state: 'proxy' })
  assert.deepEqual(worlds.counts, { detail: 1, proxy: 1 })
  assert.deepEqual(worlds.worlds, [session.worlds[1]])
  assert.deepEqual((await read('events', { kind: 'read', limit: 1 })).events, [session.events[2]])
  local.data.sessions.push({ ...session, id: 'pilot-2', online: false })
  assert.equal((await call('snapshot')).isError, true)
  assert.equal((await read('snapshot', { session: 'pilot-2' })).session.online, false)
  assert.ok(local.calls.every(([method, , auth]) => method === 'GET' && auth))
  assert.ok(local.calls.slice(0, -1).every(([, path]) => path === '/api/state'))
  assert.equal(local.calls.at(-1)[1], '/api/state?session=pilot-2')
})

test('bad credentials, paths, redirects, echoed secrets and stalled responses fail closed', async (t) => {
  const local = await service(t)
  const { cwd, call } = await launch(t, '--config', 'local.json')
  const file = join(cwd, 'local.json')
  const configure = (port, token) => writeFile(file, JSON.stringify({ port, token }))
  async function unavailable() {
    const result = await call('sessions')
    assert.equal(result.isError, true)
    assert.ok(!JSON.stringify(result).includes(local.token))
    assert.ok(!JSON.stringify(result).includes(cwd))
  }
  await unavailable()
  await configure(String(local.port), local.token)
  await unavailable()
  await configure(local.port, local.token.toUpperCase())
  await unavailable()
  await configure(local.port, local.token)
  assert.equal((await call('snapshot', { session: '../secret' })).isError, true)
  assert.equal((await call('sessions', { url: 'http://localhost' })).isError, true)
  assert.equal((await call('events', { limit: 51 })).isError, true)
  assert.equal(local.calls.length, 0)
  local.send = (response) => response.writeHead(302, { location: '/private' }).end()
  await unavailable()
  assert.equal(local.calls.length, 1)
  local.send = (response) => response.end(local.token)
  await unavailable()
  local.send = (response) =>
    response.end(JSON.stringify({ ...local.data, sessions: [{ ...session, name: local.token }] }))
  await unavailable()
  local.send = (response) => response.write('{')
  await unavailable()
})

test('offline graph supports cyclic and missing dependencies without claiming runtime activity', async (t) => {
  const { cwd, names, read } = await launch(t, '--graph', 'fixture.json')
  assert.deepEqual(names, ['stream_sessions', 'stream_snapshot', 'stream_why'])
  const cycle = graphFromRows([
    row('root', { requires: ['a', 'c'] }),
    row('a', { requires: ['b'] }),
    row('b', { requires: ['a'] }),
  ])
  await writeFile(join(cwd, 'fixture.json'), JSON.stringify(cycle))
  const result = await read('why', { id: 'root' })
  assert.equal(result.session.online, false)
  assert.equal(result.activation, undefined)
  assert.equal(result.dependencyCount, 3)
  assert.deepEqual(result.blockers.rows.find(({ id }) => id === 'c').path, ['root', 'c'])
  assert.ok(result.blockers.rows.some(({ reason }) => reason === 'cycle'))
})
