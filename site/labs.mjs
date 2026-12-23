import { createBatch } from './batch.mjs'
import { LiveUpdate, DeferredUpdate } from '@automata-pinata/stream'
import { createParticles } from './particles.mjs'
import { createReplicas } from './replicas.mjs'

const $ = (id) => document.getElementById(id)
const write = (id, value) => {
  $(id).textContent = value
}
const short = (hash) => hash.slice(0, 8)
const words = {
  idle: ['No emitter', 'Start read', 'Start a read. The reader will wait until you select Finish read.'],
  reading: [
    'Read in progress',
    'Finish read',
    'The reader paused before it returned the palette. Select Commit to check the result.',
  ],
  ready: [
    'Palette ready',
    null,
    'The decoder read both bytes. The query still finds zero particles. Select Commit to apply Glow.',
  ],
  active: [
    'Glow active',
    'Remove emitter',
    'Select a circle to read its hue. Remove the emitter when you want to see how cleanup works.',
  ],
  withdrawing: [
    'Removal pending',
    null,
    'No emitter needs the effect now. The particles keep Glow until you commit the removal.',
  ],
}

export async function showSession(bind) {
  const open = () => createParticles(undefined, { manual: true })
  let lab = await open()
  let changes
  let inspected = 0
  let line
  bind(
    {
      resetLab: async () => {
        await lab.dispose()
        lab = await open()
        inspected = 0
        changes = undefined
        line = undefined
      },
      stepLab: async () => {
        const method = { idle: 'request', reading: 'deliver', active: 'drop' }[lab.state().phase]
        if (!method) return
        await lab[method]()
        line = method
      },
      commitLab: () => {
        line = lab.state().phase === 'withdrawing' ? 'withdraw' : 'apply'
        changes = lab.commit()
      },
      spawnLab: () => lab.spawn(),
    },
    (action) => {
      const { phase, emitters, reads, bytes, glowing, particles } = lab.state()
      const [name, step, explanation] = words[phase]
      $('commit').dataset.phase = phase
      for (const element of $('activeCode').querySelectorAll('[data-line]')) {
        element.classList.toggle('ran', element.dataset.line === line)
      }
      write('labPhase', name)
      write('calls', reads + (reads === 1 ? ' read' : ' reads'))
      write('labBytes', bytes ? JSON.stringify(bytes) : '—')
      write('labNeeds', emitters)
      write('labCount', glowing)
      write(
        'lastCommit',
        changes === undefined
          ? 'No calls yet'
          : !changes.length
            ? '[]'
            : changes
                .map(
                  (change) =>
                    change.key +
                    ' · ' +
                    (change.from ? short(change.from) : 'null') +
                    ' → ' +
                    (change.to ? short(change.to) : 'null'),
                )
                .join(', '),
      )
      if (action === 'spawnLab') inspected = particles.length - 1
      function selectParticle(index) {
        inspected = index
        for (const [i, button] of [...$('membership').children].entries())
          button.setAttribute('aria-pressed', String(i === index))
        const { age, hue } = particles[index]
        write(
          'sampleValue',
          'Particle ' +
            (index + 1) +
            ' · age ' +
            age.toFixed(2) +
            ' · ' +
            (hue === null ? 'no Glow' : 'hue ' + hue.toFixed(1) + '°'),
        )
      }
      const dots = particles.map(({ hue }, i) => {
        const dot = document.createElement('button')
        dot.setAttribute('aria-label', 'Particle ' + (i + 1))
        if (hue !== null) dot.style.setProperty('--tone', 'hsl(' + hue + ' 86% 55%)')
        dot.addEventListener('click', () => selectParticle(i))
        return dot
      })
      $('membership').replaceChildren(...dots)
      selectParticle(inspected)
      let note = explanation
      if (action === 'commitLab' && !changes.length)
        note =
          phase === 'reading'
            ? 'Commit returned [] because the read is still in progress. Finish the read.'
            : 'Commit returned []. No change was ready to apply.'
      if (action === 'commitLab' && changes.length && phase === 'idle')
        note = 'Stream removed Glow. All ' + particles.length + ' particles stayed in the world.'
      if (action === 'spawnLab')
        note = glowing
          ? 'The new particle matches immediately. Koota calls the listener that Stream installed when you committed Glow.'
          : 'The new particle has no Glow trait. It will receive one when you commit the effect.'
      write('labNote', note)
      $('stepLab').hidden = !step
      if (step) write('stepLab', step)
      $('stepLab').disabled = !step
      $('commitLab').disabled = false
      $('commitLab').classList.toggle('primary', !step)
      $('spawnLab').disabled = particles.length >= 24
    },
  )
}

function graphOf(author) {
  const root = author.graph.nodes.find((node) => node.id === 'print')
  const card = document.createElement('div')
  card.className = 'printRoot'
  card.textContent = 'Print · ' + short(author.graph.revision)
  const children = document.createElement('div')
  children.className = 'fileList'
  for (const id of root.requires) {
    const file = author.graph.nodes.find((node) => node.id === id).assets[0]
    const item = document.createElement('div')
    const mark = document.createElement('i')
    mark.className = author[id]
    const info = document.createElement('small')
    info.textContent = short(file.hash) + ' · ' + file.size + ' B'
    item.append(mark, author[id], info)
    children.append(item)
  }
  $('authorGraph').replaceChildren(card, children)
}

function bar(label, copy, max) {
  const row = document.createElement('div')
  const heading = document.createElement('div')
  heading.className = 'bar'
  const revision = document.createElement('code')
  revision.textContent = short(copy.graph.revision)
  heading.append(label, revision)
  const bars = document.createElement('div')
  bars.className = 'volume'
  for (const length of [copy.treeBytes, copy.blobBytes]) {
    const segment = document.createElement('span')
    segment.style.width = (100 * length) / max + '%'
    bars.append(segment)
  }
  const sizes = document.createElement('small')
  sizes.textContent = copy.treeBytes.toLocaleString('en-US') + ' B graph + ' + copy.blobBytes + ' B files'
  row.append(heading, bars, sizes)
  return row
}

export function showReplicas(bind) {
  let lab = createReplicas()
  let first = true
  bind(
    {
      edit: () => lab.editPalette(),
      pattern: () => lab.togglePattern(),
      sync: () => {
        if (lab.sync()) first = false
      },
      resetCopies: () => {
        lab.dispose()
        lab = createReplicas()
        first = true
      },
    },
    () => {
      const { author, delta, snapshot, pending, edits } = lab.state()
      graphOf(author)
      write('chartTitle', pending ? 'Next sync' : first ? 'Initial sync' : 'Last sync')
      write('edits', pending ? edits + (edits === 1 ? ' edit' : ' edits') : 'In sync')
      write('pattern', author.pattern ? 'Remove pattern' : 'Restore pattern')
      const max = Math.max(delta.treeBytes + delta.blobBytes, snapshot.treeBytes + snapshot.blobBytes, 1)
      $('byteChart').replaceChildren(
        bar('Client 1 · ' + (first && !pending ? 'Snapshot' : 'Delta'), delta, max),
        bar('Client 2 · Snapshot', snapshot, max),
      )
      let note
      if (!pending)
        note = first
          ? 'Both clients start with the same snapshot and two files. Change the palette.'
          : 'Both clients now match the author. The bars show how many bytes each client received.'
      else if (delta.matches && snapshot.matches)
        note = 'The graph matches again. Loro still records the edits between these versions.'
      else if (!delta.blobBytes && !snapshot.blobBytes)
        note = 'Only the graph needs an update. Both clients already have all the files they need.'
      else
        note =
          'Each client needs a new palette. The revisions beside the bars show what the clients have now.'
      write('syncNote', note)
      for (const id of ['resetCopies', 'edit', 'pattern']) $(id).disabled = false
      $('sync').disabled = !pending
    },
  )
}
export async function showBatch(bind) {
  let batch = await createBatch()
  let changed = []
  bind(
    {
      batchReset: async () => {
        await batch.dispose()
        batch = await createBatch()
        changed = []
      },
      stage: () => batch.stage(),
      labels: () => {
        changed = batch.commit(LiveUpdate)
      },
      rules: () => {
        changed = batch.commit(DeferredUpdate)
      },
      finish: () => batch.finish(),
    },
    (action) => {
      const { busy, target, labels, rules, reads, vetoed } = batch.state()
      const ready = target === 2
      write('batchStatus', busy ? 'Batch in progress' : 'Batch complete')
      write('batchReads', reads + (reads === 1 ? ' read' : ' reads'))
      write('batchLabels', 'v' + labels)
      write('batchRules', 'v' + rules)
      for (const node of $('policyCode').querySelectorAll('pre'))
        node.classList.toggle('ran', node.dataset.call === action)
      $('stage').disabled = ready
      $('finish').disabled = !busy
      $('labels').disabled = !ready || labels === 2
      $('rules').disabled = !ready || rules === 2
      const next = !ready
        ? 'stage'
        : labels === 1
          ? 'labels'
          : rules === 1
            ? busy && vetoed
              ? 'finish'
              : 'rules'
            : busy
              ? 'finish'
              : null
      for (const id of ['stage', 'finish', 'labels', 'rules']) $(id).classList.toggle('primary', id === next)
      let note = 'Both features use v1. The service read one byte for both.'
      if (action === 'stage')
        note = 'Stream prepared v2. The service still uses v1 for both features. Commit the labels.'
      if (action === 'finish')
        note = ready
          ? 'The batch ended. Commit the rules to use v2 for the next batch.'
          : 'The batch ended. Prepare v2 to apply the changes between batches.'
      if (action === 'labels')
        note =
          'The log now uses v2. ' +
          (rules === 1 ? 'The service still uses v1 for the rules.' : 'The rules also use v2.')
      if (action === 'rules')
        note =
          !changed.length && vetoed
            ? 'The batch still uses v1. The policy returned false. Finish the batch to allow v2.'
            : 'The next batch will use v2. The service reused the byte it read earlier.'
      if (labels === 2 && rules === 2)
        note =
          'Both features now use v2. One read supplied the new byte, even though the commits ran separately.'
      write('batchNote', note)
    },
  )
}
