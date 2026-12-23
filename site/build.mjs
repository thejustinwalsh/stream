import { hash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { compileBatch } from './compile-batch.mjs'
import { compileParticles } from './compile-particles.mjs'
import { highlightSnippets } from './highlight.mjs'

const source = (name) => new URL(name, import.meta.url)
const output = source('../dist/site/')
const wasm = 'loro_wasm_bg.wasm'
const bytes = await readFile(new URL(import.meta.resolve('loro-crdt/web/' + wasm)))
const css = await readFile(source('style.css'))
const html = highlightSnippets(await readFile(source('index.html'), 'utf8'))
const {
  outputFiles: [bundle],
} = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['main.mjs'],
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  // Ship the compiled example without the Node-only compiler.
  define: {
    BATCH_RELEASES: JSON.stringify(await compileBatch()),
    PARTICLE_RELEASE: JSON.stringify(await compileParticles()),
  },
  bundle: true,
  minify: true,
  write: false,
})

// The Loro web loader resolves the Wasm file relative to import.meta.url.
// Keep that relationship intact even when Pages serves /<repository>/.
function version(text, file, content) {
  if (!text.includes(file)) throw Error(`Missing asset reference to ${file}`)
  return text.replaceAll(file, `${file}?v=${hash('sha256', content).slice(0, 12)}`)
}

const script = version(bundle.text, wasm, bytes)
const page = version(version(html, 'main.mjs', script), 'style.css', css)
await mkdir(output, { recursive: true })
await writeFile(new URL(wasm, output), bytes)
await writeFile(new URL('koota.jpg', output), await readFile(source('../docs/koota.jpg')))
await writeFile(new URL('main.mjs', output), script)
await writeFile(new URL('style.css', output), css)
await writeFile(new URL('index.html', output), page)
console.log('Built dist/site/')
