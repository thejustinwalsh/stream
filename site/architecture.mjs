const elements = {
  builderNode: [
    'site/compile-particles.mjs',
    'The build converts the typed array to [30, 210] so it can include the palette in the JSON that esbuild substitutes for PARTICLE_RELEASE.',
  ],
  filesNode: [
    '.github/workflows/verify.yml',
    'After the checks pass on main, GitHub Actions deploys dist/site. The palette has no separate URL in this example.',
  ],
  browserNode: [
    'site/particles.mjs',
    'Add emitter creates a Koota entity tagged Needs(Glow). The plan and its file table are already in memory.',
  ],
  demoNode: [
    'site/particles.mjs',
    'The lake calls session.commit(LiveUpdate) after session.ready() resolves. In the manual example you choose when to make the same call.',
  ],
  sessionNode: [
    'src/koota.ts',
    'The session watches for Needs(Glow). When the last emitter disappears, the session schedules removal for the next commit.',
  ],
  readerNode: [
    'site/particles.mjs',
    'Each call to read(hash) copies objects[hash] into a Uint8Array. Reusing the cached palette leaves the read count unchanged.',
  ],
  worldNode: [
    'site/particles.mjs',
    'The query counts particles that have Glow. The emitter requests the effect and never joins that query.',
  ],
}

export function showArchitecture() {
  const get = (id) => document.getElementById(id)
  function select(id) {
    for (const key of Object.keys(elements)) get(key).setAttribute('aria-pressed', String(key === id))
    const [file, detail] = elements[id]
    get('focusName').textContent = get(id).querySelector('b').textContent
    get('focusDetail').textContent = detail
    get('focusLink').href = 'https://github.com/thejustinwalsh/stream/blob/main/' + file
    get('focusLink').textContent = file.split('/').pop() + ' ↗'
  }
  function level(inside) {
    get('siteMap').hidden = inside
    get('appMap').hidden = !inside
    get('siteLevel').setAttribute('aria-pressed', String(!inside))
    get('appLevel').setAttribute('aria-pressed', String(inside))
    select(inside ? 'readerNode' : 'browserNode')
  }
  for (const key of Object.keys(elements)) {
    get(key).disabled = false
    get(key).addEventListener('click', () => select(key))
  }
  for (const id of ['siteLevel', 'appLevel']) {
    get(id).disabled = false
    get(id).addEventListener('click', () => level(id === 'appLevel'))
  }
  level(false)
}
