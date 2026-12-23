import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asset, compile, digest, feature, game } from './index.mjs'
import { openRelease } from './http.mjs'
import { loader } from './loader.mjs'

test('a static release bounds object reads and refuses invalid bytes before decode', async (t) => {
  const data = Uint8Array.of(1, 2, 3)
  const { plan } = await compile(game(feature('race', asset('recipe', data))))
  const compiled = JSON.stringify(plan)
  const head = { schema: 1, revision: plan.revision, hash: digest(compiled) }
  let file = compiled
  let incoming = [data]
  const requested = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requested.push(url.pathname)
    assert.equal(options.redirect, 'error')
    assert.equal(options.mode, 'same-origin')
    if (url.pathname === '/preview/head.json') {
      assert.equal(options.cache, 'no-cache')
      return Response.json(head)
    }
    if (url.pathname === '/preview/plans/' + head.hash + '.json') return new Response(file)
    assert.equal(url.pathname, '/preview/objects/' + digest(data))
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of incoming) controller.enqueue(chunk)
          controller.close()
        },
      }),
    )
  })
  const directory = 'https://test.invalid/preview'
  const release = await openRelease(directory)
  assert.equal(requested.length, 2)
  await assert.rejects(release.read('unknown'), /Unknown asset/)
  let decoded = 0
  const world = await loader(release, { prepare: () => ++decoded })
  t.after(() => world.dispose())
  incoming = [data, data]
  await assert.rejects(world.watch('race'), /exceeds limit/)
  incoming = [data.slice(1)]
  await assert.rejects(world.sync(), /Truncated/)
  incoming = [Uint8Array.of(9, 9, 9)]
  await assert.rejects(world.sync(), /verification/)
  assert.equal(decoded, 0)
  assert.equal(world.stats().bytes, 0)
  incoming = [data.slice(0, 1), data.slice(1)]
  await world.sync()
  world.nextHeat()
  assert.equal(world.get('race').value, 1)
  file = '{}'
  await assert.rejects(openRelease(directory), /digest mismatch/)
  assert.equal(world.get('race').value, 1)
})
