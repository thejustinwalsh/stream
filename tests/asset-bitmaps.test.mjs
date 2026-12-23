import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createAssetPool, installAssetWorker } from '@automata-pinata/stream'
import { assetStage } from '../dist/asset-stage.js'

class Bitmap {
  closed = 0
  close() {
    this.closed++
  }
}

// Node has no transferable ImageBitmap. Exercise the processor, message
// envelope, pool and stage together, substituting only the transport.
function setup(t) {
  const original = Object.getOwnPropertyDescriptors(globalThis)
  const sent = []
  let getters = 0
  globalThis.ImageBitmap = Bitmap
  globalThis.self = {
    postMessage(data, { transfer } = {}) {
      sent.push({ data, transfer })
    },
  }
  t.after(() => {
    for (const key of ['ImageBitmap', 'self']) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key])
      else delete globalThis[key]
    }
  })
  installAssetWorker({
    atlas(buffer) {
      const atlas = new Bitmap()
      const other = new Bitmap()
      const value = { atlas, frames: [atlas, other], bytes: new Uint8Array(buffer) }
      value.self = value
      Object.defineProperty(value, 'host', {
        get() {
          getters++
          return 0
        },
      })
      return { value, transfer: [buffer, atlas, other] }
    },
  })
  let worker
  const pool = createAssetPool({
    size: 1,
    createWorker() {
      worker = {
        postMessage(data) {
          void self.onmessage({ data })
        },
        terminate() {},
      }
      return worker
    },
  })
  const stage = assetStage(pool)
  t.after(() => {
    stage.dispose()
    pool.dispose()
    assert.equal(getters, 0)
  })
  const file = { type: 'atlas', hash: 'sprites' }
  const input = new Map([[file.hash, Uint8Array.of(1)]])
  const load = (signal = new AbortController().signal) => stage.acquire([file], input, signal)
  async function response() {
    await tick()
    assert.equal(sent.length, 1)
    const { data, transfer } = sent[0]
    const { atlas, frames, bytes } = data.value
    assert.equal(data.value.self, data.value)
    assert.equal(frames[0], atlas)
    assert.deepEqual(transfer, [bytes.buffer, atlas, frames[1]])
    return {
      reply: () => worker.onmessage({ data }),
      closes: () => frames.map((bitmap) => bitmap.closed),
    }
  }
  return { load, response, file }
}

test('compound bitmaps stay open until the last external pin releases', async (t) => {
  const { load, response, file } = setup(t)
  const leases = Promise.all([load(), load()])
  const { reply, closes } = await response()
  reply()
  const [first, second] = await leases
  const pin = first.retain(file)
  assert.equal(pin.value, second.get(file))
  first.release()
  second.release()
  assert.deepEqual(closes(), [0, 0])
  pin.release()
  pin.release()
  assert.deepEqual(closes(), [1, 1])
})

for (const late of [true, false]) {
  test(
    'compound bitmaps close once when a reply arrives ' + (late ? 'after' : 'before') + ' abort',
    async (t) => {
      const { load, response } = setup(t)
      const owner = new AbortController()
      const result = load(owner.signal).catch((error) => error)
      const { reply, closes } = await response()
      if (!late) reply()
      owner.abort()
      if (late) reply()
      assert.equal(await result, owner.signal.reason)
      await tick()
      assert.deepEqual(closes(), [1, 1])
    },
  )
}
