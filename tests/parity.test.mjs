import assert from 'node:assert/strict'
import test from 'node:test'
import { bytes } from '../dist/bytes.js'

test('the packaged Wasm kernel matches the native trace and a JS model', async () => {
  const { instance } = await WebAssembly.instantiate(bytes())
  const { abi, buffer, memory, step } = instance.exports
  assert.equal(abi(), 1)
  const original = memory.buffer
  const row = new Uint32Array(original, buffer(), 6)
  let active = 0,
    pending = 0,
    phase = 0
  let seed = 0x12345678,
    digest = 2166136261
  // Replay tests/native.rs. Check each intermediate result before hashing it.
  const ops = [1, 1, 1, 2, 2, 2, 2, 3, 4, 5, 6, 6, 6, 6, 6, 6]
  for (let i = 1; i <= 65536; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    const op = ops[seed & 15]
    const ticket = pending && !(seed & 16) ? pending : i
    const allowed = (seed >>> 5) & 1
    row[3] = op
    row[4] = op === 6 ? allowed : op === 1 ? i : ticket
    assert.equal(step(1), 1)

    let result = 0
    if (op === 1) {
      pending = i
      phase = 1
      result = 1
    } else if ((op === 2 || op === 3) && phase === 1 && ticket === pending) {
      if (op === 3) pending = 0
      phase = pending ? 2 : 0
      result = 1
    } else if (op === 4 || op === 5) {
      pending = 0
      phase = op === 5 && active ? 3 : 0
      result = 1
    } else if (op === 6 && allowed && phase >= 2) {
      result = phase
      active = pending
      pending = 0
      phase = 0
    }
    assert.deepEqual([row[0], row[1], row[2], row[5]], [active, pending, phase, result])
    for (const j of [0, 1, 2, 5]) digest = Math.imul(digest ^ row[j], 16777619) >>> 0
  }
  assert.equal(digest, 0xe6f02b81)
  assert.equal(memory.buffer, original)
})
