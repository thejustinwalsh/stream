import { paletteExperiment, inspectMerge } from './catalog-demo.mjs'
import { createPeerDemo } from './peer-demo.mjs'
import { createParticles } from './particles.mjs'

const $ = (id) => document.getElementById(id)
const write = (id, text) => {
  $(id).textContent = text
}
const prefix = (hash) => hash.slice(0, 10)
const hex = (bytes) => bytes.map((n) => n.toString(16).padStart(2, '0')).join(' ')
const source = 'https://github.com/thejustinwalsh/stream/blob/main/spike/'
const steps = {
  file: [
    'File bytes',
    'The two hues',
    'index',
    'Each number fits in one byte. The reader uses the hash of these bytes to find the file and check its contents.',
  ],
  PaletteKey: [
    'Loro map',
    'The Palette row',
    'catalog',
    'Look for the hash under assets. Change the last byte and the row gets a different map key.',
  ],
  GlowKey: [
    'Loro map',
    'The Glow row',
    'catalog',
    'The requires list contains the name Palette. Changing a hue leaves that name, and this key, unchanged.',
  ],
  Palette: [
    'Plan',
    'Palette has no dependencies',
    'plan',
    'Stream hashes the Palette row together with an empty list of dependencies. That gives the revision its own hash.',
  ],
  Glow: [
    'Plan',
    'Glow depends on Palette',
    'plan',
    'The dependencies list contains the revision of Palette. Flip the last bit and watch that entry change.',
  ],
  plan: [
    'Plan',
    'The ordered plan',
    'plan',
    'The plan includes both feature revisions. Only deferred features enter simDigest, so these edits leave it unchanged.',
  ],
}

function colors(element, hues) {
  element.replaceChildren(
    ...hues.map((hue) => {
      const chip = document.createElement('i')
      chip.style.background = 'hsl(' + hue + ' 85% 54%)'
      return chip
    }),
  )
}

// Preserve exact UTF-8 input on request. A line break before dependencies
// makes the nested revision visible even in a short inspector.
function showInput(input, exact, changes) {
  const pre = $('traceInput')
  const object = input.value
  const json = JSON.stringify(object)
  if (exact || Array.isArray(object)) {
    pre.textContent = Array.isArray(object) ? hex(object) : json
    return
  }
  const formatted = json
    .replaceAll(',"dependencies":', ',\n"dependencies":')
    .replaceAll(',"assets":', ',\n"assets":')
  const content = document.createDocumentFragment()
  for (const token of formatted.split(/("[a-zA-Z0-9._-]+":?|null|\b\d+\b)/)) {
    if (!token) continue
    if (!token.startsWith('"') && !/^(null|\d+)$/.test(token)) {
      content.append(token)
      continue
    }
    const span = document.createElement('span')
    span.textContent = token
    span.className = changes.has(token.slice(1, -1))
      ? 'deltaHash'
      : token.endsWith(':')
        ? 'tok-property'
        : token.startsWith('"')
          ? 'tok-string'
          : 'tok-number'
    content.append(span)
  }
  pre.replaceChildren(content)
}

function tracePalette(model, bind) {
  const original = model.build(model.original)
  let current = original
  let part = 'Glow'
  let exact = false
  let busy = false
  const slider = $('endHue')
  const nodes = document.querySelectorAll('[data-part]')
  const changed = (id) => current.inputs[id].hash !== original.inputs[id].hash
  const bytes = () => current.inputs.file.value

  function inspect() {
    const [type, title, file, reason] = steps[part]
    const input = current.inputs[part]
    write('traceTitle', title)
    write('traceType', type)
    write('traceWhy', reason)
    $('traceSource').href = source + file + '.mjs'
    const id = (item) => item.key ?? item.hash
    write('oldHash', id(original.inputs[part]))
    write('newHash', id(input))
    $('newHash').classList.toggle('changed', changed(part))
    const raw = part === 'file'
    $('formatInput').hidden = raw
    $('formatInput').disabled = false
    write('formatInput', exact ? 'Pretty print' : 'Exact input')
    write('traceLabel', raw ? 'Hash input · hex' : exact ? 'Hash input · UTF-8' : 'Hash input · formatted')
    const changes = Object.keys(current.inputs)
      .filter(changed)
      .map((id) => current.inputs[id].hash)
    showInput(input, exact, new Set(changes))
    for (const node of nodes) node.setAttribute('aria-pressed', String(node.dataset.part === part))
    write('traceStatus', title + ' · ' + (changed(part) ? 'Changed' : 'Unchanged'))
  }

  function draw() {
    const [from, to] = bytes()
    slider.value = to
    slider.disabled = false
    write('hueValue', to + '°')
    write('sourceBytes', 'Uint8Array.of(' + from + ', ' + to + ')')
    write('fileHex', hex(bytes()) + ' · 2 bytes')
    write('snapshotSize', current.snapshot.byteLength.toLocaleString('en-US') + ' bytes')
    $('resetHue').disabled = to === model.original
    $('saveSnapshot').disabled = $('flipBit').disabled = false
    $('tryPalette').disabled = busy
    for (const node of nodes) {
      const id = node.dataset.part
      node.disabled = false
      node.classList.toggle('changed', changed(id))
      node.querySelector('code').textContent = prefix(current.inputs[id].hash)
      node.querySelector('span').textContent = changed(id) ? 'Changed' : 'Same'
    }
    for (const edge of document.querySelectorAll('[data-edge]')) {
      edge.classList.toggle('changed', changed(edge.dataset.edge))
    }
    inspect()
  }

  function edit(to) {
    current = model.build(to)
    $('glowStrip').replaceChildren()
    write('stripNote', 'Read the hues from 12 particles.')
    draw()
  }
  slider.addEventListener('input', () => edit(slider.valueAsNumber))
  for (const node of nodes) {
    node.addEventListener('click', () => {
      part = node.dataset.part
      inspect()
      $('traceInput').scrollTop = 0
    })
  }

  async function run() {
    const build = current
    busy = true
    $('tryPalette').disabled = true
    try {
      const world = await createParticles(build.release)
      try {
        await world.addEmitter()
        if (current !== build) return
        const { particles, glowing } = world.state()
        const hues = particles.map((particle) => particle.hue)
        colors($('glowStrip'), hues)
        write('stripNote', glowing + ' particles · ' + hues[0] + '° to ' + hues.at(-1) + '°')
      } finally {
        await world.dispose()
      }
    } finally {
      busy = false
      $('tryPalette').disabled = false
    }
  }
  function save() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([current.snapshot]))
    link.download = 'features-' + bytes().join('-') + '.loro'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  bind(
    {
      flipBit: () => edit(bytes()[1] ^ 1),
      resetHue: () => edit(model.original),
      formatInput: () => {
        exact = !exact
      },
      tryPalette: run,
      saveSnapshot: save,
    },
    draw,
  )
}

function renderKeys(element, keys) {
  element.replaceChildren(
    ...keys.map((key) => {
      const code = document.createElement('code')
      const [id, hash] = key.split(':')
      code.textContent = id + ':' + hash.slice(0, 8)
      code.title = key
      return code
    }),
  )
}
function compareImports(model, bind) {
  const cases = {
    split: [
      'Glow',
      'Palette · 210',
      'A defines Glow. B supplies the Palette row that Glow requires. Both orders produce the same plan.',
    ],
    same: [
      'Glow + Palette · 210',
      'Palette · 210',
      'Both authors supplied Palette. The map contains a single Palette key because their normalized rows match.',
    ],
    conflict: [
      'Glow + Palette · 210',
      'Palette · 211',
      'Three keys survive. Stream finds two definitions for Palette and rejects the build in both orders.',
    ],
  }
  let mode
  let snapshots
  let replayed
  function select(which) {
    mode = which
    snapshots = model.authors(mode)
    replayed = false
  }
  function column(side, first, second) {
    const before = inspectMerge([first])
    const after = inspectMerge(replayed ? [first, second, snapshots.a] : [first, second])
    renderKeys($('keys' + side), before.keys)
    renderKeys($('last' + side), after.keys)
    for (const [step, result] of [
      ['first', before],
      ['result', after],
    ]) {
      const status = $(step + side)
      status.classList.toggle('rejected', !!result.error)
      status.textContent = result.error ?? 'Plan ' + prefix(result.plan.revision)
    }
    return after
  }
  select('split')
  bind(
    {
      splitCase: () => select('split'),
      sameCase: () => select('same'),
      conflictCase: () => select('conflict'),
      replayRows: () => {
        replayed = true
      },
    },
    () => {
      const [a, b, note] = cases[mode]
      for (const name of Object.keys(cases)) {
        const button = $(name + 'Case')
        button.disabled = false
        button.setAttribute('aria-pressed', String(name === mode))
      }
      write('declA', a)
      write('declB', b)
      const left = column('A', snapshots.a, snapshots.b)
      const right = column('B', snapshots.b, snapshots.a)
      const agree = JSON.stringify(left.keys) === JSON.stringify(right.keys)
      write('mergeMatch', agree ? 'Same ' + left.keys.length + ' keys' : 'Keys differ')
      $('replayRows').disabled = replayed
      write('mergeNote', (replayed ? 'Replay added no keys. ' : '') + note)
    },
  )
}

function peerMessage(state, action) {
  if (action === 'peerReplay')
    return 'Loro recognized both operation IDs. Replaying them left the counters unchanged.'
  if (state.fetchedBytes)
    return 'B copied ' + state.fetchedBytes + ' file bytes. Neither version vector changed.'
  if (state.enabled)
    return (
      'B sent ' +
      state.enableBytes +
      ' bytes to enable the palette. Glow is eligible on B, but the new file is still missing.'
    )
  if (state.converged)
    return 'The rows and version vectors match. Both edits survived. B knows the new hash and still needs the file.'
  if (state.sent.a)
    return 'Both copies name the new file. Only B has switched the palette off. A still needs B’s edit.'
  if (state.sent.b) return 'Both copies block Glow. The hashes differ because B still needs A’s edit.'
  return 'Both authors started from one ' + state.snapshotBytes + '-byte snapshot. Send either edit first.'
}

function showOperations(changes) {
  const body = $('operations')
  body.replaceChildren()
  for (const { id, parents, field, value } of changes) {
    const summary =
      field === 'definition' ? prefix(JSON.parse(value).variants[0].assets[0].hash) : String(value)
    const row = body.insertRow()
    for (const label of [id, parents.join(' + '), field, summary]) row.insertCell().textContent = label
  }
  write(
    'opNote',
    changes.length === 2
      ? 'For definition, the table shows the first ten digits of the file hash. Enable and sync adds a third operation.'
      : 'B·2 depends on both original edits. It turns the new palette on.',
  )
}

function showPeers(bind) {
  const demo = createPeerDemo()
  bind(
    {
      sendA: () => demo.send('a'),
      sendB: () => demo.send('b'),
      peerReplay: () => demo.replay(),
      peerEnable: () => demo.enable(),
      peerFetch: () => demo.fetch(),
      peerReset: () => demo.reset(),
    },
    (action) => {
      const state = demo.state()
      for (const id of ['a', 'b']) {
        const side = id.toUpperCase()
        const peer = state[id]
        write('peerHash' + side, prefix(peer.hash))
        write('available' + side, String(peer.available))
        write('eligibility' + side, peer.glow)
        write('local' + side, peer.missing ? 'Missing' : hex(peer.hues))
        const [from, to] = peer.hues
        const swatch = $('colors' + side)
        swatch.classList.toggle('missing', !!peer.missing)
        colors(
          swatch,
          peer.missing ? [] : Array.from({ length: 12 }, (_, i) => from + ((to - from) * i) / 11),
        )
        $('vector' + side).replaceChildren(
          ...state.vectors[id].map((n, i) => {
            const cell = document.createElement('code')
            cell.textContent = ['Base', 'A', 'B'][i] + ' ' + n
            cell.classList.toggle('absent', n === 0)
            return cell
          }),
        )
        $('send' + side).disabled = state.sent[id]
        write('packet' + side, state.bytes[id] + ' B · ' + (state.sent[id] ? 'Delivered' : 'Unsent'))
      }
      $('peerReplay').disabled = !state.converged || action === 'peerReplay'
      $('peerReset').disabled = !state.sent.a && !state.sent.b
      $('peerEnable').disabled = !state.converged || state.enabled
      $('peerFetch').disabled = !state.enabled || !state.b.missing
      if (!action || action === 'peerReset' || action === 'peerEnable') showOperations(demo.history())
      write('treeState', state.converged ? 'Trees agree' : 'Trees differ')
      write('peerNote', peerMessage(state, action))
    },
  )
}

export function showCompiler(bind) {
  const model = paletteExperiment(PARTICLE_RELEASE)
  tracePalette(model, bind)
  compareImports(model, bind)
  showPeers(bind)
}
