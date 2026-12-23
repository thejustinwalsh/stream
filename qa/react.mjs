// No HTTP server or application fixtures. All inputs come from this package.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { bindReact, createScope } from '@automata-pinata/stream/live'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = new URL('../', import.meta.url)
const example = `
import React, { Suspense, use, useState, useSyncExternalStore, useTransition } from 'react'
import { createRoot } from 'react-dom/client'
import { bindReact, createScope } from '@automata-pinata/stream/live'
import { createWorld } from 'koota/isolated'
import { trait, required } from 'koota'
import { useTrait, useWorld, WorldProvider } from 'koota/react'

const { useLive } = bindReact({ use, useSyncExternalStore })
const planet = radius => Object.freeze({ radius })
const Body = trait(required())
const world = createWorld()
const gates = { first: Promise.withResolvers(), second: Promise.withResolvers() }
const scope = createScope({
  async start(key) {
    if (key === 'broken') throw Error('Planet unavailable')
    return planet(await gates[key].promise)
  }
})
const initial = scope.request('first')

class Boundary extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  render() { return this.state.error?.message ?? this.props.children }
}

function Planet({ source }) {
  const body = useLive(source)
  return <output>{body.radius}</output>
}

function App() {
  const [source, set] = useState(initial)
  const [pending, transition] = useTransition()
  function select(key) {
    const next = scope.request(key)
    transition(() => set(next))
  }
  return <>
    <button onClick={() => select('second')}>{pending ? 'Switching' : 'Switch'}</button>
    <button onClick={() => select('broken')}>Fail</button>
    <main>
      <Boundary>
        <Suspense fallback={<span>Loading</span>}>
          <Planet source={source}/>
        </Suspense>
      </Boundary>
    </main>
  </>
}

const root = createRoot(document.getElementById('app'))
function Reader() {
  const body = useTrait(useWorld(),Body)
  return <output>{body?.radius ?? 'Absent'}</output>
}
window.demo = {
  attach() {
    root.render(<WorldProvider world={world}><Reader /></WorldProvider>)
  },
  detach() { root.render(null) },
  publish(radius) { world.upsert(Body,planet(radius)) },
  version: React.version,
  first: () => gates.first.resolve(64),
  second: () => gates.second.resolve(65),
  // Observe React's instrumentation without using it as a readiness signal.
  flags: () => [Object.hasOwn(initial, 'status'), initial.status, Object.hasOwn(initial, 'value'), Object.hasOwn(Promise.prototype, 'status')],
  update() {
    scope.publish('second', planet(66))
    return scope.peek('second').live.read().radius
  },
  close() { root.unmount(); scope.dispose(); world.destroy() },
}
root.render(<App/>)
`
const result = await build({
  stdin: { contents: example, resolveDir: fileURLToPath(root), loader: 'jsx' },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
})
if (process.argv.includes('--bundle-only')) process.exit(0)

// Server rendering must use the supplied initial snapshot even if the live value has advanced.
const { useLive } = bindReact(React)
const scope = createScope()
scope.publish('radius', 66)
const source = scope.request('radius')
function ServerPlanet() {
  return React.createElement(
    'output',
    null,
    useLive(source, () => 64),
  )
}
try {
  const html = await renderToReadableStream(React.createElement(ServerPlanet))
  assert.equal(await new Response(html).text(), '<output>64</output>')
  assert.equal((await source).read(), 66)
} finally {
  scope.dispose()
}

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_PATH || chromium.executablePath(),
  args: ['--mute-audio'],
})
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error.message)
  })
  await page.route('**/*', (route) => route.abort())
  await page.setContent('<div id="app"></div>')
  await page.addScriptTag({ content: result.outputFiles[0].text })
  const expectState = (button, content) =>
    page.waitForFunction(
      ([button, content]) =>
        document.querySelector('button')?.textContent === button &&
        document.querySelector('main')?.textContent === content,
      [button, content],
    )
  await expectState('Switch', 'Loading')
  const pending = await page.evaluate(() => window.demo.flags())
  await page.evaluate(() => window.demo.first())
  await expectState('Switch', '64')
  const resolved = await page.evaluate(() => window.demo.flags())
  assert.equal(pending[3], false)
  assert.equal(resolved[3], false)
  await page.getByRole('button', { name: 'Switch' }).click()
  await expectState('Switching', '64')
  await page.evaluate(() => window.demo.second())
  await expectState('Switch', '65')
  assert.equal(await page.evaluate(() => window.demo.update()), 66)
  await expectState('Switch', '66')
  await page.getByRole('button', { name: 'Fail' }).click()
  await expectState('Switch', 'Planet unavailable')
  await page.evaluate(() => window.demo.attach())
  const output = page.locator('output')
  await output.filter({ hasText: 'Absent' }).waitFor()
  await page.evaluate(() => window.demo.publish(70))
  await output.filter({ hasText: '70' }).waitFor()
  await page.evaluate(() => window.demo.detach())
  await output.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    window.demo.publish(75)
    window.demo.attach()
  })
  await output.filter({ hasText: '75' }).waitFor()
  await page.evaluate(() => window.demo.close())
  assert.deepEqual(errors, [])
  console.log('Koota mounted before install and after unobserved replacement.')
  console.log({ react: await page.evaluate(() => window.demo.version), pending, resolved })
  console.log('SSR snapshot 64. Suspense → 64 → transition kept 64 → 65 → live update 66 → error boundary.')
  await checkBitmaps(browser)
} finally {
  await browser.close()
}

// Exercise Chromium's transfer semantics with a real module worker. Structured
// cloning must preserve the aliases across the result and transfer metadata.
async function checkBitmaps(browser) {
  async function bundle(contents) {
    const result = await build({
      stdin: { contents, resolveDir: fileURLToPath(root) },
      bundle: true,
      write: false,
      format: 'esm',
    })
    return result.outputFiles[0].text
  }
  const worker = await bundle(`
    import { installAssetWorker } from '@automata-pinata/stream/live'
    installAssetWorker({
      async atlas(buffer) {
        const atlas = await createImageBitmap(new ImageData(2, 2))
        const other = await createImageBitmap(new ImageData(3, 3))
        const value = { atlas, frames: [atlas, other], bytes: new Uint8Array(buffer) }
        value.self = value
        return { value, transfer: [atlas, other, buffer] }
      }
    })
  `)
  const client = await bundle(`
    import { createAssetPool } from './dist/asset-pool.js'
    import { assetStage } from './dist/asset-stage.js'
    window.decode = async () => {
      const pool = createAssetPool({
        size: 1, timeoutMs: 15000,
        createWorker: () => new Worker('/atlas.js', { type: 'module' }),
      })
      const stage = assetStage(pool)
      try {
        const file = { type: 'atlas', hash: 'sprites' }
        const bytes = new Map([[file.hash, Uint8Array.of(23)]])
        const load = () => stage.acquire([file], bytes, new AbortController().signal)
        const [first, second] = await Promise.all([load(), load()])
        const pin = first.retain(file)
        const { atlas, frames } = pin.value
        const shared = pin.value === second.get(file) && atlas === frames[0] && pin.value.self === pin.value
        const closes = []
        for (const bitmap of frames) {
          const close = bitmap.close.bind(bitmap)
          bitmap.close = () => { closes.push(bitmap.width); close() }
        }
        first.release()
        second.release()
        const before = frames.map(bitmap => bitmap.width)
        pin.release()
        pin.release()
        return { shared, before, after: frames.map(bitmap => bitmap.width), closes, byte: pin.value.bytes[0] }
      } finally {
        stage.dispose()
        pool.dispose()
      }
    }
  `)
  const page = await browser.newPage()
  const origin = 'https://stream.test/'
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<html></html>' })
    if (url === origin + 'atlas.js') return route.fulfill({ contentType: 'text/javascript', body: worker })
    return route.abort()
  })
  await page.goto(origin)
  await page.addScriptTag({ content: client, type: 'module' })
  await page.waitForFunction(() => typeof window.decode === 'function')
  const result = await page.evaluate(() => window.decode())
  assert.deepEqual(result, { shared: true, before: [2, 3], after: [0, 0], closes: [2, 3], byte: 23 })
  console.log('Cyclic worker result retained two shared bitmaps until the last pin, then closed each once.')
}
