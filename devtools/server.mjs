#!/usr/bin/env node
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { snapshotSchema } from './schema.mjs'

const max = 1_900_000
const ttl = 120_000
const pages = new Map([
  ['/', 'index.html'],
  ['/ui.mjs', 'ui.mjs'],
  ['/graph-view.mjs', 'graph-view.mjs'],
  ['/ui.css', 'ui.css'],
])
const secret = () => randomBytes(32).toString('hex')
const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[0-9]+$/

export async function startInspector({ config = 'artifacts/.env.stream-dev', origin } = {}) {
  const sessions = new Map(),
    token = secret(),
    pushToken = secret()
  let address, game
  function allowOrigin(value) {
    if (!local.test(value)) throw Error('Expected a loopback game origin')
    game = value
  }
  if (origin) allowOrigin(origin)
  function publish(input) {
    const value = snapshotSchema.parse(input)
    if (Buffer.byteLength(JSON.stringify(value)) > max) throw Error('Inspector snapshot too large')
    const now = Date.now()
    if (sessions.size >= 4 && !sessions.has(value.id)) sessions.delete(sessions.keys().next().value)
    sessions.delete(value.id)
    sessions.set(value.id, { ...value, updatedAt: now })
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    function finish(status, body = '', type = 'text/plain') {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    try {
      if (req.headers.host !== address) return finish(403)
      const url = new URL(req.url, 'http://' + address)
      if (url.pathname === '/api/push') {
        if (req.headers.origin && req.headers.origin !== game) return finish(403)
        if (game && req.headers.origin === game) {
          res.setHeader('Access-Control-Allow-Origin', game)
          res.setHeader('Access-Control-Allow-Methods', 'POST')
          res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type')
        }
        if (req.method === 'OPTIONS') return finish(204)
        if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + pushToken) return finish(403)
        if (req.headers['content-type'] !== 'application/json') return finish(415)
        const parts = []
        let bytes = 0
        for await (const part of req) {
          bytes += part.length
          if (bytes > max) return finish(413)
          parts.push(part)
        }
        publish(JSON.parse(Buffer.concat(parts).toString()))
        return finish(204)
      }
      if (req.method !== 'GET') return finish(405)
      if (url.pathname === '/api/state') {
        if (req.headers.authorization !== 'Bearer ' + token) return finish(403)
        const target = url.searchParams.get('session'),
          now = Date.now(),
          snapshots = []
        for (const [id, session] of sessions) {
          const age = now - session.updatedAt
          if (age > ttl) {
            sessions.delete(id)
            continue
          }
          if (target && target !== id) continue
          snapshots.push({ ...session, online: age <= 6000 })
        }
        return finish(200, JSON.stringify({ schema: 1, now, sessions: snapshots }), 'application/json')
      }
      const file = pages.get(url.pathname)
      if (!file) return finish(404)
      const type = file.endsWith('.mjs')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html'
      return finish(200, await readFile(new URL(file, import.meta.url)), type)
    } catch {
      return finish(400, 'Invalid inspector request')
    }
  })
  server.requestTimeout = 6000
  await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept))
  const { port } = server.address()
  address = '127.0.0.1:' + port
  const originUrl = 'http://' + address
  const path = resolve(config)
  const descriptor = JSON.stringify({ port, token })
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, descriptor, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    server.close()
    if (error.code === 'EEXIST')
      throw Error(
        'Inspector descriptor already exists. Close the other instance or supply --config with a new private path.',
      )
    throw error
  }
  return {
    url: originUrl + '/#' + token,
    publisher: { endpoint: originUrl + '/api/push', token: pushToken },
    allowOrigin,
    publish,
    async close() {
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
      if ((await readFile(path, 'utf8').catch(() => '')) === descriptor) await unlink(path)
      sessions.clear()
    },
  }
}

export function previewGraph(inspector, graph, events = [], metrics = {}) {
  inspector.publish({
    id: 'release',
    name: 'Release graph',
    graph,
    connections: [],
    worlds: [],
    events,
    metrics,
  })
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { config: { type: 'string' }, graph: { type: 'string' }, origin: { type: 'string' } },
  })
  const graph = values.graph ? JSON.parse(await readFile(values.graph, 'utf8')) : null
  const app = await startInspector(values)
  let ticker
  try {
    if (graph) {
      previewGraph(app, graph)
      ticker = setInterval(() => previewGraph(app, graph), 4000)
    }
    console.log('Inspector', app.url)
    if (values.origin) console.log('Local development writer', JSON.stringify(app.publisher))
    await new Promise((done) => {
      process.once('SIGINT', done)
      process.once('SIGTERM', done)
    })
  } finally {
    clearInterval(ticker)
    await app.close()
  }
}
