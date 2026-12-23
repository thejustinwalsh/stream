import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'

const site = new URL('../dist/site/', import.meta.url)
const files = new Map([
  ['/index.html', 'text/html; charset=utf-8'],
  ['/main.mjs', 'text/javascript; charset=utf-8'],
  ['/style.css', 'text/css; charset=utf-8'],
  ['/koota.jpg', 'image/jpeg'],
  ['/loro_wasm_bg.wasm', 'application/wasm'],
])

export function createSiteServer() {
  return createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    const [path] = request.url.split('?')
    const file = path === '/' ? '/index.html' : path
    const type = files.get(file)
    if (!type) return response.writeHead(404).end()

    try {
      const body = await readFile(new URL(file.slice(1), site))
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      })
      response.end(body)
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end()
    }
  })
}

if (import.meta.main) {
  const server = createSiteServer()
  server.listen(Number(process.env.PORT ?? 4173), '127.0.0.1', () => {
    console.log(`http://127.0.0.1:${server.address().port}/`)
  })
}
