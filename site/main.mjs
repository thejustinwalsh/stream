import { showArchitecture } from './architecture.mjs'
import { showDeltaCompare } from './delta-compare.mjs'
import { showCompiler } from './inside.mjs'
import { createParticles } from './particles.mjs'
import { showSession, showReplicas, showBatch } from './labs.mjs'
import { createPrint } from './runtime.mjs'
import { night, light, illustration } from './art.mjs'

const $ = (id) => document.getElementById(id)
const write = (id, text) => {
  $(id).textContent = text
}
const plural = (n) => (n === 1 ? '1 emitter' : n + ' emitters')

function showError(error) {
  console.error(error)
  $('error').hidden = false
  write('error', 'The example stopped. Reload the page to reset it.')
}

// A single user action can span several awaits. Let each example finish its
// own transition before accepting another click, independently of the other.
function bind(actions, draw) {
  let busy = false
  for (const [id, action] of Object.entries(actions)) {
    $(id).addEventListener('click', async () => {
      if (busy) return
      busy = true
      try {
        await action()
        draw(id)
      } catch (error) {
        showError(error)
      } finally {
        busy = false
      }
    })
  }
  draw()
}

async function showWorld() {
  $('art').innerHTML = night()
  let world = await createParticles()
  bind(
    {
      add: () => world.addEmitter(),
      remove: () => world.removeEmitter(),
      spawn: () => world.spawn(),
      clear: async () => {
        await world.dispose()
        world = await createParticles()
      },
    },
    (action) => {
      const { particles, emitters, glowing } = world.state()
      $('add').disabled = emitters === 2
      $('remove').disabled = emitters === 0
      $('spawn').disabled = particles.length >= 48
      $('clear').disabled = false
      const lights = $('particles')
      // Preserve the motion of existing particles when a new one joins.
      if (action === 'spawn') {
        lights.insertAdjacentHTML('beforeend', light(particles.at(-1), particles.length - 1))
      } else if (lights.childElementCount !== particles.length || glowing !== Number($('query').value)) {
        lights.innerHTML = particles.map(light).join('')
      }
      $('art').setAttribute(
        'aria-label',
        particles.length + ' particles over a mountain lake. ' + glowing + ' are glowing.',
      )
      write('numParticles', particles.length)
      write('numGlowing', glowing)
      write('numEmit', plural(emitters))
      write('palette', emitters ? '2 bytes' : 'idle')
      write('glow', glowing ? 'attached' : 'idle')
      write('query', glowing)
      document.querySelector('.chain').classList.toggle('on', emitters > 0)
      const count = particles.length
      let note
      if (!emitters && action === 'remove') {
        note = 'Stream removed Glow from all ' + count + ' particles. The particles stayed in the world.'
      } else if (!emitters) {
        note =
          'Each star is a Koota entity with a Particle trait. Add an emitter to request Glow for all ' +
          count +
          '.'
      } else if (action === 'spawn') {
        note = 'The listener gave the new particle Glow. The query now finds ' + glowing + ' particles.'
      } else if (action === 'remove') {
        note = 'One request remains. Remove the last emitter to see what stays in the world.'
      } else if (emitters === 2) {
        note = 'Two emitters now request Glow. Each particle still has one copy of the trait.'
      } else {
        note =
          'Stream added Glow to all ' +
          glowing +
          ' particles. Add a second emitter to share the same palette.'
      }
      write('instructions', note)
    },
  )
}

const positions = { palette: [25, 23], pattern: [75, 23], print: [50, 76] }
const title = (id) => id[0].toUpperCase() + id.slice(1)
const short = (hash) => hash.slice(0, 8)

// The viewer reads the active graph projection and the loader diagnostics
// separately. An eligible graph node can still be waiting on its bytes.
function renderGraph(state, selected, select) {
  const { graph, assets, phase, blocked } = state
  const root = graph.nodes.find((node) => node.id === 'print')
  const waiting = phase === 'waiting'
  const paths = root.requires.map((id) => {
    const [x, y] = positions[id]
    const [cx, cy] = positions[root.id]
    const available = !['failed', 'held'].includes(assets[id].status)
    return `<path class="${available && waiting ? 'flow' : ''}" stroke="${available ? '#244afa' : '#9fa5b5'}" d="M${x} ${y} C${x} 64 ${cx} 38 ${cx} ${cy}"/>`
  })
  const canvas = $('graph')
  const prior = canvas.contains(document.activeElement)
  canvas.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">' + paths.join('') + '</svg>'
  for (const node of graph.nodes) {
    const { id } = node
    const asset = assets[id]
    const status = asset?.status ?? (blocked.some((item) => item.id === id) ? 'blocked' : phase)
    const button = document.createElement('button')
    button.className = 'node'
    button.dataset.state = status
    button.dataset.id = id
    button.style.left = positions[id][0] + '%'
    button.style.top = positions[id][1] + '%'
    button.setAttribute('aria-pressed', String(selected === id))
    button.append(title(id))
    const value = document.createElement('span')
    value.textContent = status
    button.append(value)
    button.addEventListener('click', () => select(id))
    canvas.append(button)
    if (selected === id && prior) button.focus({ preventScroll: true })
  }
  const asset = assets[selected]
  const problem = blocked.find((item) => item.id === selected)
  const name = (state.candidate ?? state.live)[selected]
  if (asset)
    write(
      'nodeInfo',
      title(name) +
        ' · ' +
        asset.size +
        ' B · ' +
        short(asset.hash) +
        (problem ? ' · ' + problem.reason : ''),
    )
  else
    write(
      'nodeInfo',
      problem
        ? 'Blocked by ' +
            blocked
              .filter((item) => item.reason === 'delivery')
              .map((item) => item.id)
              .join(', ')
        : 'Requires ' + root.requires.join(' + '),
    )
}

function trace(message) {
  const item = document.createElement('li')
  const count = document.createElement('span')
  count.textContent = String(
    Number($('log').firstElementChild?.firstElementChild?.textContent ?? 0) + 1,
  ).padStart(2, '0')
  item.append(count, message)
  $('log').prepend(item)
  if ($('log').childElementCount > 5) $('log').lastChild.remove()
}

const phases = { live: 'Live', waiting: 'Waiting', failed: 'Blocked', ready: 'Ready' }
const nextPalette = { cobalt: 'coral', coral: 'orchid', orchid: 'cobalt' }
async function showDelivery() {
  let demo = await createPrint()
  let selected = 'print'
  let current
  let lastEdit
  function choose(id) {
    selected = id
    renderGraph(demo.state(), selected, choose)
  }
  $('inspect').addEventListener('click', () => {
    const { graph, assets, phase, blocked, failures } = demo.state()
    write('snapshot', JSON.stringify({ graph, assets, phase, blocked, failures }, null, 2))
    $('raw').showModal()
  })
  $('close').addEventListener('click', () => $('raw').close())
  bind(
    {
      advance: async () => {
        const { live, phase } = demo.state()
        if (phase === 'live') {
          await demo.stage(
            { palette: nextPalette[live.palette], pattern: live.pattern === 'arcs' ? 'lines' : 'arcs' },
            { hold: 'pattern' },
          )
          selected = 'pattern'
        } else if (phase === 'waiting') await demo.release()
        else if (phase === 'failed') await demo.retry()
        else if (!demo.commit()) throw Error('The prepared print could not commit')
      },
      fault: async () => {
        if (demo.state().phase === 'waiting') {
          await demo.fail()
          selected = 'print'
        } else {
          const { live } = demo.state()
          await demo.stage({ palette: nextPalette[live.palette] })
          selected = 'pattern'
        }
      },
      attempt: () => {
        const changed = demo.commit()
        if (changed) throw Error('Stream applied a blocked selection')
      },
      replace: async () => {
        const { candidate, live } = demo.state()
        const palette = Object.keys(nextPalette).find((p) => p !== candidate.palette && p !== live.palette)
        await demo.stage({ palette: palette ?? nextPalette[live.palette] })
        selected = 'pattern'
      },
      restart: async () => {
        await demo.dispose()
        demo = await createPrint()
        selected = 'print'
        current = undefined
        lastEdit = undefined
        $('log').replaceChildren()
      },
    },
    (action) => {
      const state = demo.state()
      const { live, phase, candidate, assets } = state
      const letter = candidate?.revision
      const replaced = lastEdit
      lastEdit = letter
      if (live.revision !== current) {
        current = live.revision
        $('poster').innerHTML = illustration(live)
        const description = title(live.palette) + ' · ' + title(live.pattern)
        $('poster').setAttribute('aria-label', 'Print ' + current + ' · ' + description)
        write('edition', live.revision)
        write('liveHash', short(state.graph.revision))
        write('liveValue', description)
      }
      $('delivery').dataset.phase = phase
      write('phase', phases[phase] + ' · ' + (letter ?? current))
      for (const id of ['advance', 'restart', 'inspect', 'fault', 'replace']) $(id).disabled = false
      $('fault').hidden = !['live', 'waiting'].includes(phase)
      $('attempt').hidden = phase !== 'failed'
      $('replace').hidden = !['waiting', 'failed'].includes(phase)
      write('fault', phase === 'live' ? 'Palette only' : 'Corrupt pattern')
      if (letter) write('replace', 'Skip ' + letter)
      let description
      let message
      switch (phase) {
        case 'live':
          write('advance', 'Prepare update')
          message =
            action === 'advance'
              ? 'Print ' +
                current +
                ' now uses the new inputs. Select Palette only to check whether Stream reads the pattern again.'
              : 'Select Palette or Pattern to inspect the file size and hash prefix.'
          description = 'Print ' + current + ' uses ' + live.palette + ' and ' + live.pattern + '.'
          break
        case 'waiting':
          write('advance', 'Deliver pattern')
          message =
            'The palette for ' +
            letter +
            ' arrived. The pattern is on hold. Select Corrupt pattern to change one bit before delivery.'
          description = 'Stream received the palette for ' + letter + '. Print ' + current + ' stays live.'
          break
        case 'failed':
          write('advance', 'Retry ' + letter)
          message =
            'Stream rejected the pattern. It kept print ' +
            current +
            '. Select Try commit to check the result.'
          description = 'The pattern for ' + letter + ' failed the hash check.'
          break
        case 'ready': {
          const reused = assets.pattern.status === 'cached'
          const reason =
            action === 'replace'
              ? 'You skipped ' +
                replaced +
                '. Print ' +
                letter +
                ' uses a different palette and the pattern from ' +
                current +
                '.'
              : reused
                ? 'The hash matches the cached pattern, so Stream reused it.'
                : 'Both files passed the hash check.'
          write('advance', 'Commit ' + letter)
          message = reason + ' Commit ' + letter + ' to replace print ' + current + '.'
          description =
            (action === 'replace' ? 'You skipped ' + replaced + '. ' : '') +
            letter +
            ' is ready. ' +
            (reused ? 'Stream reused the pattern.' : 'Both files passed.')
          break
        }
      }
      if (action === 'attempt') {
        message =
          'commit() returned false. The print still uses both files from ' +
          current +
          '. Retry ' +
          letter +
          ' to read the original pattern.'
        description = 'Commit returned false. Print ' + current + ' stayed live.'
      }
      write('message', message)
      trace(description)
      renderGraph(state, selected, choose)
    },
  )
}

Promise.all([
  showWorld(),
  showDelivery(),
  showSession(bind),
  showReplicas(bind),
  showArchitecture(),
  showDeltaCompare(),
  showBatch(bind),
  showCompiler(bind),
]).catch(showError)
