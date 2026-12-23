// Shared renderer for the local observer and read-only release snapshots.
const $ = (id) => document.getElementById(id)
const pageSize = 96
export { element, svg, table, display, bytes, short, symbol, timestamp }
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const display = (v) => (typeof v === 'number' ? number.format(v) : String(v))

const timestamp = (ms) => new Date(ms).toISOString().replace('T', ' ')
const bytes = (value) =>
  value < 1024
    ? value + ' B'
    : value < 1048576
      ? display(value / 1024) + ' KiB'
      : display(value / 1048576) + ' MiB'
const short = (hash) => hash?.slice(0, 10) ?? '—'
const symbol = (value) => element('span', value, 'dot ' + value)

function element(tag, text, className) {
  const item = document.createElement(tag)
  if (text != null) item.textContent = text
  if (className) item.className = className
  return item
}
function svg(tag, attrs) {
  const item = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value)
  return item
}
function row(label, value) {
  const item = element('div', null, 'row')
  item.append(element('span', label), value instanceof Node ? value : element('span', value))
  return item
}
function table(headers, rows) {
  const wrap = element('div', null, 'scroll')
  const grid = element('table')
  const heading = grid.createTHead().insertRow()
  for (const title of headers) heading.append(element('th', title))
  const body = grid.createTBody()
  for (const values of rows) {
    const row = body.insertRow()
    for (const value of values) row.insertCell().append(value)
  }
  wrap.append(grid)
  return wrap
}

export function graphView(showGraph) {
  let selected,
    current,
    lastGraph,
    page = 0
  function featureLink(id) {
    const link = element('button', id, 'link')
    link.onclick = () => {
      focus(id)
    }
    return link
  }
  function focus(id) {
    // A report can switch sessions before this graph has ever been drawn.
    showGraph()
    selected = id
    $('search').value = ''
    $('filter').value = 'all'
    page = Math.max(0, Math.floor(current.graph.nodes.findIndex((n) => n.id === id) / pageSize))
    renderGraph()
    $('canvas')
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  function links(node) {
    const refs = node.requires.map((id) => [id, 'Requires'])
    if (node.parent) refs.unshift([node.parent, 'Parent'])
    if (node.alongside) refs.push([node.alongside, 'Alongside'])
    return refs
  }
  function details(node, state) {
    const panel = $('details')
    if (!node) {
      panel.replaceChildren(element('p', 'Select a feature to inspect its release and connections.'))
      return
    }
    const content = document.createDocumentFragment()
    const add = (...items) => content.append(...items)
    const header = element('div', null, 'row')
    header.append(element('span', 'Feature', 'kicker'), symbol(state))
    add(header, element('h1', node.id))
    add(row('Eligibility', node.reason ?? node.status))
    if (!current.release) add(row('Demand', node.demanded ? 'Requested' : 'None'))
    if (node.archived) add(row('Retained for', 'Earlier builds'))
    if (node.capability) add(row('Capability', element('code', node.capability)))
    if (node.activate) add(row('Boundary', node.activate))
    if (node.order != null) add(row('Projection order', node.order + 1))
    if (node.output) add(row('Output', node.output), row('Output order', node.outputOrder))
    if (node.start != null) add(row('Starts', timestamp(node.start)))
    if (node.end != null) add(row('Ends', timestamp(node.end)))
    const refs = links(node)
    const users = current.graph.nodes.filter((n) => links(n).some(([id]) => id === node.id))
    if (refs.length || users.length) {
      add(element('h2', 'Dependencies'))
      for (const [id, kind] of refs) add(row(kind, featureLink(id)))
      for (const user of users) add(row('Used by', featureLink(user.id)))
    }
    if (current.connections.length) {
      add(element('h2', 'Connections'))
      for (const c of current.connections) {
        const states = []
        if (c.active.includes(node.id)) states.push('Active · ' + short(c.activeVersions?.[node.id]))
        if (c.staged.includes(node.id)) states.push('Staged · ' + short(c.stagedVersions?.[node.id]))
        const blocked = c.blocked.find((b) => b.id === node.id)
        if (blocked) states.push('Blocked · ' + blocked.reason)
        add(row(c.name, states.join(' / ') || 'Idle'))
      }
    }
    add(element('h2', 'Assets · ' + node.assets.length))
    for (const file of node.assets) {
      add(row(file.id, (file.type ?? 'bytes') + ' · ' + bytes(file.size)), element('code', file.hash, 'hash'))
    }
    if (!node.assets.length) add(element('p', 'No assets selected.'))
    if (node.revision) add(element('h2', 'Feature revision'), element('code', node.revision, 'hash'))
    add(element('h2', 'Projection'), row('Evaluated', timestamp(current.graph.at)))
    if (current.graph.nextChange != null) add(row('Next change', timestamp(current.graph.nextChange)))
    add(element('code', current.graph.revision, 'hash'))
    const previous = panel.querySelector('h1')?.textContent
    panel.replaceChildren(content)
    if (previous !== node.id) panel.scrollTop = 0
  }

  // Layer the visible subgraph by longest prerequisite path. Keep unconnected
  // features in a compact grid below it. Cycles stay inspectable in a final layer.
  function layout(nodes, available) {
    const index = new Map(nodes.map((node) => [node.id, { node, depth: 0, count: 0, users: [] }]))
    const edges = []
    for (const target of index.values()) {
      for (const [id, kind] of links(target.node)) {
        const source = index.get(id)
        if (!source) continue
        edges.push({ source, target, kind })
        source.users.push(target)
        target.count++
        target.input = true
      }
    }
    const ready = [],
      singles = [],
      layers = []
    for (const item of index.values()) {
      if (item.count) continue
      if (item.users.length) ready.push(item)
      else singles.push(item)
    }
    for (const item of ready) {
      ;(layers[item.depth] ??= []).push(item)
      for (const child of item.users) {
        child.depth = Math.max(child.depth, item.depth + 1)
        if (!--child.count) ready.push(child)
      }
    }
    const cycles = [...index.values()].filter((item) => item.count)
    if (cycles.length) layers.push(cycles)
    const inset = 24,
      pitch = 86
    const minimum = available < 490 ? 135 : 182
    const width = Math.max(available, layers.length * (minimum + 45) - 45 + inset * 2)
    const columns = Math.max(1, Math.min(4, Math.floor((width - 24) / (minimum + 20))))
    const area = width - inset * 2
    // Give each connected group its own row span. A single long chain stays
    // aligned even alongside an unrelated feature with dozens of children.
    const groups = new Map()
    for (const item of index.values()) if (item.input || item.users.length) groups.set(item, [item])
    for (const { source, target } of edges) {
      const left = groups.get(source)
      const right = groups.get(target)
      if (left === right) continue
      for (const item of right) groups.set(item, left)
      left.push(...right)
    }
    let tall = 0
    for (const group of new Set(groups.values())) {
      const columns = Map.groupBy(group, (item) => (item.count ? layers.length - 1 : item.depth))
      const height = Math.max(...[...columns.values()].map((items) => items.length)) * pitch
      for (const column of columns.values())
        column.forEach((item, i) => {
          item.y = inset + tall + ((i + 0.5) * height) / column.length - pitch / 2
        })
      tall += height
    }
    const card = Math.min(258, Math.floor((area - 45 * (layers.length - 1)) / Math.max(1, layers.length)))
    const gap = Math.min(176, (area - card * layers.length) / Math.max(1, layers.length - 1))
    const origin = (width - layers.length * card - (layers.length - 1) * gap) / 2
    layers.forEach((layer, x) =>
      layer.forEach((item) => {
        item.x = origin + x * (card + gap)
        item.width = card
      }),
    )
    const loose = Math.min(260, Math.floor((area - (columns - 1) * 18) / columns))
    const below = inset + tall + (tall && singles.length ? 20 : 0)
    singles.forEach((item, i) => {
      item.x =
        (width - (loose + 18) * Math.min(columns, singles.length) + 18) / 2 + (i % columns) * (loose + 18)
      item.y = below + pitch * Math.floor(i / columns)
      item.width = loose
    })
    return {
      items: [...index.values()],
      edges,
      width,
      height: below + Math.ceil(singles.length / columns) * pitch + 8,
    }
  }

  function draw(nodes, state) {
    const canvas = $('canvas')
    const { items, edges, width, height } = layout(nodes, $('viewport').clientWidth)
    const lines = svg('svg', { width, height, 'aria-hidden': true })
    for (const { source: a, target: b, kind } of edges) {
      const x = a.x + a.width,
        y = a.y + 33,
        end = b.y + 33
      const bend = Math.max(24, (b.x - x) * 0.5)
      const path = svg('path', { d: `M${x} ${y} C${x + bend} ${y} ${b.x - bend} ${end} ${b.x} ${end}` })
      if (kind === 'Alongside') path.setAttribute('stroke-dasharray', '5 4')
      if (a.node.id === selected || b.node.id === selected) path.classList.add('selected')
      lines.append(path)
    }
    const fragment = document.createDocumentFragment()
    fragment.append(lines)
    for (const { node, x, y, width, input, users } of items) {
      const status = state(node)
      const button = element('button', null, 'node ' + status)
      button.dataset.node = node.id
      button.title = node.id + ' · ' + status
      button.setAttribute('aria-pressed', String(node.id === selected))
      if (input) button.classList.add('in')
      if (users.length) button.classList.add('out')
      Object.assign(button.style, { left: x + 'px', top: y + 'px', width: width + 'px' })
      const caption = node.archived
        ? 'Archived'
        : (node.reason ?? node.output ?? node.capability ?? node.activate ?? node.status)
      const total = node.assets.reduce((n, a) => n + a.size, 0)
      button.append(
        element('strong', node.id, 'dot'),
        element('small', caption),
        element('small', total ? bytes(total) : status),
      )
      button.onclick = () => {
        const keyboard = button.matches(':focus-visible')
        selected = node.id
        renderGraph()
        if (keyboard) canvas.querySelector('[aria-pressed="true"]')?.focus()
      }
      fragment.append(button)
    }
    if (!items.length) fragment.append(element('p', 'No matching features.', 'notice'))
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
    canvas.replaceChildren(fragment)
  }

  function renderGraph() {
    if (!current) return
    const nodes = current.graph.nodes
    const active = new Set(current.connections.flatMap((c) => c.active))
    const staged = new Set(current.connections.flatMap((c) => c.staged))
    const state = (node) =>
      node.reason
        ? 'blocked'
        : active.has(node.id)
          ? 'active'
          : staged.has(node.id)
            ? 'staged'
            : node.demanded
              ? 'demanded'
              : 'eligible'
    const query = $('search').value.toLowerCase().trim()
    const mode = $('filter').value
    const visible = nodes.filter((n) => {
      if (
        query &&
        ![n.id, n.capability, n.output, n.reason, ...n.assets.map((a) => a.id)].some((s) =>
          s?.toLowerCase().includes(query),
        )
      )
        return false
      if (mode === 'active') return active.has(n.id)
      if (mode === 'staged') return staged.has(n.id)
      if (mode === 'demanded') return n.demanded
      return mode === 'all' || mode === n.status
    })
    const max = Math.max(1, Math.ceil(visible.length / pageSize))
    page = Math.min(page, max - 1)
    const subset = visible.slice(page * pageSize, (page + 1) * pageSize)
    const node =
      subset.find((n) => n.id === selected) ??
      subset.find((n) => active.has(n.id)) ??
      subset.find((n) => n.demanded) ??
      subset[0]
    selected = node?.id
    const key = JSON.stringify([
      current.id,
      current.graph,
      current.connections,
      selected,
      page,
      query,
      mode,
      $('viewport').clientWidth,
    ])
    if (lastGraph === key) return
    lastGraph = key
    $('count').textContent = visible.length + ' / ' + nodes.length
    $('pages').hidden = max === 1
    $('page').textContent = page + 1 + ' / ' + max
    $('prev').disabled = page === 0
    $('next').disabled = page === max - 1
    draw(subset, state)
    details(node, node && state(node))
  }

  $('search').oninput = $('filter').onchange = () => {
    page = 0
    $('viewport').scrollTo(0, 0)
    renderGraph()
  }
  $('prev').onclick = () => {
    page--
    renderGraph()
    $('viewport').scrollTo(0, 0)
  }
  $('next').onclick = () => {
    page++
    renderGraph()
    $('viewport').scrollTo(0, 0)
  }

  return {
    featureLink,
    focus,
    render(session) {
      if (current?.id !== session.id) {
        selected = undefined
        lastGraph = undefined
        page = 0
        $('search').value = ''
        $('filter').value = 'all'
        $('viewport').scrollTo(0, 0)
      }
      current = session
      renderGraph()
    },
  }
}
