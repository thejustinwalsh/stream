// Embed the small, import-free kernel so a route can start without extra fetches.
import { readFile, writeFile } from 'node:fs/promises'
const wasm = await readFile('dist/target/wasm32-unknown-unknown/release/stream.wasm')
const module = await WebAssembly.compile(wasm)
if (WebAssembly.Module.imports(module).length) throw Error('Unexpected Wasm import')
const data = wasm.toString('base64')
await writeFile(
  'dist/bytes.js',
  `export const bytes = () => Uint8Array.from(atob('${data}'), c => c.charCodeAt(0))\n`,
)
console.log('Embedded', wasm.length, 'Wasm bytes')
