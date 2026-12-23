import { createReplicas } from './replicas.mjs'

// Record one history so revisiting an edit shows the very same encoded bytes.
export function measurePaletteEdits(count) {
  const lab = createReplicas()
  try {
    return Array.from({ length: count }, () => {
      lab.editPalette()
      const { edits, author, delta, snapshot } = lab.state()
      return { edits, palette: author.palette, delta, snapshot }
    })
  } finally {
    lab.dispose()
  }
}

const bytes = (n) => n.toLocaleString('en-US') + ' B'

export function showDeltaCompare() {
  const $ = (id) => document.getElementById(id)
  const slider = $('deltaEdits')
  const samples = measurePaletteEdits(Number(slider.max))
  const first = samples.find(({ delta, snapshot }) => delta.treeBytes > snapshot.treeBytes)
  const peak = Math.max(...samples.flatMap(({ delta, snapshot }) => [delta.treeBytes, snapshot.treeBytes]))
  const x = (edits) => (100 * (edits - 1)) / (samples.length - 1)
  function plot(line, key) {
    const points = samples.map((p) => [x(p.edits), 100 - (100 * p[key].treeBytes) / peak])
    $(line).setAttribute('points', points.join(' '))
  }
  plot('deltaLine', 'delta')
  plot('fullLine', 'snapshot')

  function draw() {
    const { edits, palette, delta, snapshot } = samples[slider.valueAsNumber - 1]
    const update = bytes(delta.treeBytes)
    const full = bytes(snapshot.treeBytes)
    $('deltaCount').textContent = edits + ' / ' + samples.length
    $('deltaSize').textContent = update
    $('fullSize').textContent = full
    slider.setAttribute(
      'aria-valuetext',
      edits + ' of ' + samples.length + ', delta ' + update + ', snapshot ' + full,
    )
    $('deltaCursor').setAttribute('x1', x(edits))
    $('deltaCursor').setAttribute('x2', x(edits))
    const gap = delta.treeBytes - snapshot.treeBytes
    const difference = gap
      ? 'The delta costs ' + bytes(Math.abs(gap)) + (gap > 0 ? ' more.' : ' less.')
      : 'Both graphs cost the same.'
    const crossover = edits === first?.edits ? ' This is the first larger delta.' : ''
    const demand = ' Each client needs ' + bytes(delta.blobBytes) + ' for ' + palette + '.'
    $('deltaResult').textContent = difference + crossover + demand
  }
  slider.addEventListener('input', draw)
  slider.disabled = false
  draw()
}
