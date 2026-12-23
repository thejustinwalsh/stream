import { graphView, element, svg, table, display, bytes, short, symbol } from './graph-view.mjs'
// Read only. A frozen view keeps its own sample and never pauses the game.
const $ = (id) => document.getElementById(id)
const token = location.hash.slice(1)
const tabs = [...document.querySelectorAll('[data-tab]')]
let tab = 'graph',
  frozen = false,
  sessions = [],
  current,
  chosen
let request, lastReport
const histories = new Map()
const time = (ms) => new Date(ms).toISOString().slice(11, 23)
const view = graphView(() => show('graph'))
function sample(session) {
  const history = histories.get(session.id) ?? []
  if (history.at(-1)?.updatedAt === session.updatedAt) return
  history.push({ updatedAt: session.updatedAt, metrics: session.metrics })
  if (history.length > 60) history.shift()
  histories.set(session.id, history)
}
function metric(key, value) {
  const cell = element('div', null, 'metric')
  cell.append(element('code', key), element('strong', display(value)))
  const ys = (histories.get(current.id) ?? []).map((s) => s.metrics[key]).filter(Number.isFinite)
  if (ys.length > 1) {
    const low = Math.min(...ys),
      high = Math.max(...ys)
    const points = ys
      .map(
        (v, i) =>
          (i * 200) / (ys.length - 1) + ',' + (high === low ? 15 : 28 - (26 * (v - low)) / (high - low)),
      )
      .join(' ')
    const chart = svg('svg', { viewBox: '0 0 200 30', preserveAspectRatio: 'none', 'aria-hidden': true })
    chart.append(
      svg('polyline', {
        points,
        stroke: 'currentColor',
        fill: 'none',
        'stroke-width': 1.5,
        'vector-effect': 'non-scaling-stroke',
      }),
    )
    cell.append(chart)
    cell.title = 'Last ' + ys.length + ' samples · ' + display(low) + ' to ' + display(high)
  }
  return cell
}

function renderReport() {
  const panel = $('report')
  const { events, worlds, metrics, connections } = current
  const key = JSON.stringify([
    current.id,
    tab,
    tab === 'metrics' ? current.updatedAt : tab === 'worlds' ? worlds : events,
  ])
  if (key === lastReport) return
  lastReport = key
  const title = tabs.find((button) => button.dataset.tab === tab).textContent.trim()
  const heading = element('h1', title)
  panel.replaceChildren(heading)
  if (tab === 'timeline') {
    if (!events.length) return panel.append(element('p', 'No events in this sample.'))
    const ids = new Set(current.graph.nodes.map((n) => n.id))
    panel.append(
      table(
        ['Time · UTC', 'Event', 'Feature', 'Detail'],
        events
          .toReversed()
          .map((event) => [
            element('code', time(event.at)),
            event.kind,
            ids.has(event.id) ? view.featureLink(event.id) : (event.id ?? '—'),
            event.detail ?? '—',
          ]),
      ),
    )
  } else if (tab === 'worlds') {
    if (!worlds.length) return panel.append(element('p', 'This session has no world samples.'))
    const far = Math.max(1, ...worlds.map((w) => w.distance ?? 0))
    const sorted = worlds.toSorted((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
    panel.append(
      table(
        ['World', 'Residency', 'Distance', 'Relative distance'],
        sorted.map((w) => {
          const bar = element('div', null, 'bar ' + w.state)
          const amount = element('i')
          amount.style.width = (100 * w.distance) / far + '%'
          bar.append(amount)
          return [w.id, symbol(w.state), w.distance === null ? '—' : display(w.distance), bar]
        }),
      ),
    )
  } else {
    if (connections.length)
      panel.append(
        table(
          [
            'Connection',
            'Revision',
            'Active',
            'Staged',
            'Blocked',
            'Bytes held',
            'Objects',
            'Running',
            'Queued',
          ],
          connections.map((c) => [
            c.name,
            element('code', short(c.revision)),
            c.active.length,
            c.staged.length,
            c.blocked.length,
            bytes(c.stats.bytes),
            c.stats.objects,
            c.stats.running,
            c.stats.queued,
          ]),
        ),
      )
    if (!Object.keys(metrics).length) return panel.append(element('p', 'No host metrics in this sample.'))
    const grid = element('div', null, 'metrics')
    for (const [key, value] of Object.entries(metrics)) grid.append(metric(key, value))
    panel.append(element('h2', 'Host samples'), grid)
  }
}

function show(nextTab) {
  if (tab !== nextTab) $('report').scrollTop = 0
  tab = nextTab
  for (const button of tabs) button.setAttribute('aria-pressed', String(button.dataset.tab === tab))
  $('graph').hidden = !current || tab !== 'graph'
  $('report').hidden = !current || tab === 'graph'
  if (!current) return
  if (tab === 'graph') view.render(current)
  else renderReport()
}
function status(label, state = '') {
  $('status').textContent = label
  $('status').className = state
}
function refresh() {
  const previous = current?.id
  current =
    sessions.find((s) => s.id === chosen) ??
    sessions.find((s) => s.id !== 'release' && s.online) ??
    sessions[0]
  if (current?.id !== previous) {
    lastReport = undefined
  }
  const picker = $('session')
  const entries = sessions.map((s) => [
    s.id,
    s.name + (sessions.some((other) => other !== s && other.name === s.name) ? ' · ' + s.id.slice(0, 6) : ''),
  ])
  if (!entries.length) entries.push(['', 'No sessions'])
  const key = JSON.stringify(entries)
  if (picker.dataset.entries !== key) {
    picker.replaceChildren(...entries.map(([id, name]) => new Option(name, id)))
    picker.dataset.entries = key
  }
  picker.value = current?.id ?? ''
  picker.disabled = sessions.length < 2
  $('freeze').disabled = $('download').disabled = !current
  $('empty').hidden = !!current
  if (!current) {
    status('Waiting')
    $('revision').textContent = ''
    $('empty').replaceChildren(
      element('h1', 'Waiting for a session'),
      element('p', 'Connect a local game or open a release graph.'),
    )
  } else {
    const { sequence, revision } = current.graph
    $('revision').textContent = (sequence == null ? '' : 'Release ' + sequence + '  ·  ') + short(revision)
    $('revision').title = revision
    if (frozen) status('Frozen', 'staged')
    else if (!current.online) status('Stale', 'blocked')
    else if (current.id === 'release') status('Snapshot', 'demanded')
    else status('Live', 'active')
  }
  show(tab)
}

async function update() {
  if (request || frozen) return
  const controller = new AbortController()
  request = controller
  const timer = setTimeout(() => controller.abort(), 4000)
  try {
    const response = await fetch('/api/state', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw Error('Inspector unavailable')
    const data = await response.json()
    if (frozen || controller.signal.aborted) return
    sessions = data.sessions.sort((a, b) => a.id.localeCompare(b.id))
    for (const id of histories.keys()) if (!sessions.some((s) => s.id === id)) histories.delete(id)
    for (const item of sessions) sample(item)
    refresh()
  } catch {
    if (frozen) return
    status('Disconnected', 'blocked')
    if (!current)
      $('empty').replaceChildren(
        element('h1', 'Inspector unavailable'),
        element('p', 'Open the private inspector link from your local Stream process.'),
      )
  } finally {
    clearTimeout(timer)
    request = undefined
  }
}
$('session').onchange = () => {
  chosen = $('session').value
  refresh()
}
$('freeze').onclick = () => {
  frozen = !frozen
  const action = frozen ? 'Resume' : 'Freeze'
  const button = $('freeze')
  button.querySelector('span').textContent = action
  button.setAttribute('aria-label', action)
  button.setAttribute('aria-pressed', String(frozen))
  button.querySelector('path').setAttribute('d', frozen ? 'M4 2 13 8 4 14Z' : 'M5 3v10M11 3v10')
  if (frozen) {
    request?.abort()
    refresh()
  } else {
    status('Connecting')
    update()
  }
}
$('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }))
  const link = element('a')
  link.href = url
  link.download = 'stream-' + current.id + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
for (const button of tabs) button.onclick = () => show(button.dataset.tab)
new ResizeObserver(() => {
  if (current && tab === 'graph') view.render(current)
}).observe($('viewport'))
update()
setInterval(update, 750)
