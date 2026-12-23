import assert from 'node:assert/strict'
import test from 'node:test'
import { installAssetWorker } from '@automata-pinata/stream'

const encode = (text) => new TextEncoder().encode(text).buffer

// Exercise the worker protocol with real structured cloning and buffer detachment.
function worker(t, processors) {
  const replies = []
  const scope = { postMessage: (message, options) => replies.push(structuredClone(message, options)) }
  const previous = globalThis.self
  globalThis.self = scope
  t.after(() => {
    if (previous === undefined) delete globalThis.self
    else globalThis.self = previous
  })
  installAssetWorker(processors)
  let next = 0
  return async (type, buffer) => {
    const id = ++next
    await scope.onmessage({ data: { id, type, buffer } })
    assert.equal(replies.length, 1)
    const reply = replies.pop()
    assert.equal(reply.id, id)
    if (!reply.ok) throw Error(reply.error)
    return reply.value
  }
}

test('text and JSON reject malformed input and keep JSON data out of the protocol', async (t) => {
  const process = worker(t)
  await assert.rejects(process('text', Uint8Array.of(0xff).buffer))
  await assert.rejects(process('json', Uint8Array.of(34, 0xff, 34).buffer))
  await assert.rejects(process('json', encode('{')))
  assert.equal(await process('text', encode('海')), '海')
  const record = { id: 9, value: true, transfer: ['data'] }
  assert.deepEqual(await process('json', encode(JSON.stringify(record))), record)
})

test('bytes and finite little-endian floats transfer their original backing store', async (t) => {
  const process = worker(t)
  const bytes = Uint8Array.of(1, 2, 255).buffer
  assert.deepEqual(await process('bytes', bytes), Uint8Array.of(1, 2, 255))
  assert.equal(bytes.byteLength, 0)
  const samples = Uint8Array.of(0, 0, 192, 63, 0, 0, 0, 192).buffer
  assert.deepEqual(await process('f32', samples), Float32Array.of(1.5, -2))
  assert.equal(samples.byteLength, 0)
  await assert.rejects(process('f32', new ArrayBuffer(3)), /Incomplete/)
  for (const high of [128, 192])
    await assert.rejects(process('f32', Uint8Array.of(0, 0, high, 127).buffer), /Non-finite/)
})

test('only host-registered names resolve and custom processors can transfer nested values', async (t) => {
  const process = worker(t, {
    __proto__: { inherited: () => ({ value: 'unexpected' }) },
    async mesh(buffer) {
      return { value: { indices: new Uint8Array(buffer) }, transfer: [buffer] }
    },
    raw: (buffer) => ({ value: buffer }),
    invalid: () => ({ value: () => {} }),
    malformed: (buffer) => ({ value: buffer, transfer: buffer }),
    empty: () => ({ value: undefined }),
  })
  for (const type of ['constructor', '__proto__', 'toString', './asset.js', 'inherited', ['mesh']])
    await assert.rejects(process(type, new ArrayBuffer(1)), /Unknown asset type/)
  await assert.rejects(process('mesh', [1]), /Expected an asset buffer/)
  await assert.rejects(process('invalid', new ArrayBuffer(1)))
  await assert.rejects(process('malformed', new ArrayBuffer(1)), /transfer list/)
  await assert.rejects(process('empty', new ArrayBuffer(1)), /no value/)
  const input = Uint8Array.of(3, 1, 2).buffer
  const mesh = await process('mesh', input)
  assert.deepEqual(mesh.indices, Uint8Array.of(3, 1, 2))
  assert.equal(input.byteLength, 0)
  const raw = await process('raw', mesh.indices.buffer)
  assert.equal(raw.byteLength, 3)
  assert.equal(mesh.indices.byteLength, 0)
})
