// A sampler observes public state. It never wraps a simulation step or changes
// the host's fetch, tick, Koota queries, clock or release decisions.
import { graphFromRows } from './graph.mjs'

const versions = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.revision]))
function inspectConnection(name, c) {
  const active = c.plan(),
    staged = c.staged()
  return {
    name,
    active: active.active.map((r) => r.id),
    staged: staged?.active.map((r) => r.id) ?? [],
    activeVersions: versions(active.active),
    stagedVersions: versions(staged?.active ?? []),
    revision: active.revision,
    stagedRevision: staged?.revision ?? null,
    blocked: (staged ?? active).blocked.map(({ id, reason }) => ({ id, reason })),
    stats: c.stats(),
  }
}

export function createInspector({ name = 'Stream', endpoint, token, interval = 500 } = {}) {
  if (
    endpoint &&
    (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/api\/push$/.test(endpoint) || !/^[a-f0-9]{64}$/.test(token))
  )
    throw Error('A loopback Stream development endpoint and push token are required')
  if (!Number.isSafeInteger(interval) || interval < 200) throw Error('Invalid inspector sample interval')
  const connections = new Map(),
    sources = [],
    demand = [],
    events = []
  const id = crypto.randomUUID()
  let sampleWorlds = () => [],
    feed,
    options,
    stopped = false,
    prior = new Map(),
    cached,
    request
  function event(kind, id, detail) {
    if (stopped) return
    events.push({ at: Date.now(), kind, id, detail })
    if (events.length > 120) events.shift()
  }
  function snapshot() {
    const current = new Map()
    function change(key, value, kind, ref, label) {
      current.set(key, value)
      if (prior.get(key) !== value) event(kind, ref, label)
    }
    const links = []
    const roots = new Set()
    for (const [key, connection] of connections) {
      const view = inspectConnection(key, connection)
      links.push(view)
      for (const feature of view.active) {
        roots.add(feature)
        change(key + '/active/' + feature, view.activeVersions[feature], 'activated', feature, key)
      }
      for (const feature of view.staged) {
        roots.add(feature)
        change(key + '/pending/' + feature, view.stagedVersions[feature], 'staged', feature, key)
      }
      for (const { id, reason } of view.blocked) change(key + '/blocked/' + id, reason, 'blocked', id, reason)
    }
    for (const key of prior.keys())
      if (key.includes('/active/') && !current.has(key))
        event('released', key.split('/').at(-1), key.split('/')[0])
    for (const sample of demand) for (const root of sample()) roots.add(root)
    const now = Math.floor(options?.now?.() ?? Date.now()),
      sequence = feed?.head?.sequence ?? null
    const key = JSON.stringify([feed?.head?.state, sequence, ...[...roots].sort()])
    if (
      !cached ||
      key !== cached.key ||
      now < cached.graph.at ||
      (cached.graph.nextChange !== null && now >= cached.graph.nextChange)
    ) {
      cached = {
        key,
        graph: graphFromRows(feed?.tree.rows() ?? [], {
          now,
          capabilities: options?.capabilities,
          roots,
          sequence,
        }),
      }
    }
    const graph = cached.graph
    if (sequence !== null) change('head', sequence, 'release', undefined, 'Revision ' + sequence)
    const worlds = sampleWorlds().map(({ id, state, distance }) => ({
      id,
      state,
      distance: Number.isFinite(distance) ? Math.round(distance) : null,
    }))
    for (const row of worlds) change('world/' + row.id, row.state, 'world', row.id, row.state)
    prior = current
    return {
      id,
      name,
      graph,
      connections: links,
      worlds,
      events: events.slice(),
      metrics: Object.assign({}, ...sources.map((f) => f())),
    }
  }
  async function send() {
    if (stopped || request || !endpoint) return
    request = new AbortController()
    const timer = setTimeout(() => request?.abort(), 3000)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(snapshot()),
        signal: request.signal,
      })
      if (!response.ok) throw Error()
    } catch {
      if (events.at(-1)?.kind !== 'inspector.unavailable') event('inspector.unavailable')
    } finally {
      clearTimeout(timer)
      request = undefined
    }
  }
  const timer = endpoint ? setInterval(send, interval) : undefined
  return {
    event,
    snapshot,
    graph(source, settings = {}) {
      feed = source
      options = settings
      cached = undefined
    },
    connection(name, c) {
      if (typeof c?.then === 'function')
        c.then(
          (value) => {
            if (!stopped) connections.set(name, value)
          },
          () => event('connection.failed', name),
        )
      else connections.set(name, c)
      return c
    },
    worlds(sample) {
      sampleWorlds = sample
    },
    metrics(sample) {
      sources.push(sample)
    },
    demand(sample) {
      demand.push(sample)
    },
    dispose() {
      stopped = true
      clearInterval(timer)
      request?.abort()
      connections.clear()
      sources.length = demand.length = 0
      feed = cached = undefined
      sampleWorlds = () => []
    },
  }
}
