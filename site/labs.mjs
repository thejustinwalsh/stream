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
  idle: ['No emitter', 'Start read', 'Start read pauses the first request before the palette arrives.'],
  reading: [
    'Read in progress',
    'Finish read',
    'The colors are still loading. Try Commit before you finish the read.',
  ],
  ready: [
    'Palette ready',
    null,
    'Both bytes are ready. Add a particle before committing to check whether it gets a color.',
  ],
  active: [
    'Glow active',
    'Remove emitter',
    'New particles get Glow automatically. Remove the emitter to see how long that lasts.',
  ],
  withdrawing: [
    'Removal pending',
    null,
    'With no emitters left, will a new particle get a color? Add one before the next commit.',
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
      cancelLab: async () => {
        await lab.drop()
        line = 'drop'
      },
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
          ? 'The listener is still active. It gave this particle Glow as soon as it joined the world.'
          : 'This particle has no color yet. It will join the query when you commit Glow.'
      if (action === 'cancelLab')
        note =
          'The last request disappeared before activation. No particle acquired Glow. Try committing now.'
      $('cancelLab').hidden = $('cancelLab').disabled = phase !== 'reading' && phase !== 'ready'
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
        note = 'The final print matches the cached one. Loro still has edits to send.'
      else if (!delta.blobBytes && !snapshot.blobBytes)
        note = 'Only the graph needs an update. Both clients already have all the files they need.'
      else
        note =
          'The bars show the next transfer. The codes beside them identify the prints still on display.'
      write('syncNote', note)
      for (const id of ['resetCopies', 'edit', 'pattern']) $(id).disabled = false
      $('sync').disabled = !pending
    },
  )
}
export async function showBatch(bind) {
  let batch = await createBatch()
  bind(
    {
      batchReset: async () => {
        await batch.dispose()
        batch = await createBatch()
      },
      stage: () => batch.stage(),
      labels: () => batch.commit(LiveUpdate),
      rules: () => batch.commit(DeferredUpdate),
      finish: () => (batch.state().busy ? batch.finish() : batch.startNext()),
    },
    (action) => {
      const { busy, target, labels, rules, reads, vetoed } = batch.state()
      const { title, points, awarded, round } = batch.scoreboard()
      const loaded = target === 2
      const next = !loaded
        ? 'stage'
        : labels === 1
          ? 'labels'
          : rules === 1 && !(busy && vetoed)
            ? 'rules'
            : 'finish'
      const call = action === 'finish' && busy ? 'start' : action
      for (const node of $('policyCode').querySelectorAll('pre'))
        node.classList.toggle('ran', node.dataset.call === call)
      write('batchStatus', 'Race ' + round + (busy ? ' · In progress' : ' · Final'))
      write('batchTarget', loaded ? 'Update loaded' : 'Update available')
      write('batchReads', reads + (reads === 1 ? ' file read' : ' file reads'))
      write('batchLabels', 'v' + labels)
      write('batchRules', 'v' + rules)
      write('raceTitle', title)
      write('activeTitle', title)
      write('activePoints', points.join(' / '))
      for (let i = 0; i < 3; i++) {
        const cell = $('score' + (i + 1))
        cell.textContent = awarded[i] === undefined ? 'Racing' : awarded[i] + ' pts'
        cell.classList.toggle('racing', awarded[i] === undefined)
      }
      $('stage').disabled = loaded
      $('labels').disabled = !loaded || labels === 2
      $('rules').disabled = !loaded || rules === 2
      $('finish').disabled = false
      write('finish', busy ? 'Finish race' : 'Start next race')
      for (const id of ['stage', 'finish', 'labels', 'rules'])
        $(id).classList.toggle('primary', id === next)
      let note
      if (!loaded)
        note =
          'One file contains a new title, “Night Cup”, and double points. Load the update to see what changes.'
      else if (action === 'rules' && busy && rules === 1)
        note =
          'Mika is still racing. The server returned false to keep second place at 8 points. Finish the race, then apply the points.'
      else if (rules === 2 && awarded[0] !== points[0])
        note =
          'The new table is active. Ari keeps the 10 points already awarded. Start the next race to see the new first-place score.'
      else if (rules === 2 && labels === 1)
        note = 'The server now awards double points. You can still change the title independently.'
      else if (rules === 2)
        note = busy
          ? 'Ari earned 20 points this time. Finish the race to see how many Mika and Sol earn.'
          : 'All three drivers earned double points. Stream prepared both changes with one read of the new file.'
      else if (!busy)
        note = 'The results are final. Apply points now to change the table for the next race.'
      else if (labels === 2) note = 'The new title is live. Try Apply points while Mika is still racing.'
      else
        note =
          'The update is ready. The display still uses both original values. Try applying the new title.'
      write('batchNote', note)
    },
  )
}
