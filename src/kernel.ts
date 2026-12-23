import { bytes } from './bytes.js'

// ABI 1. The Rust Slot is the only transition implementation in the package.
export const Request = 1,
  Ready = 2,
  Fail = 3,
  Reset = 4,
  Remove = 5
const Commit = 6,
  WIDTH = 6,
  CAPACITY = 256
export type Row = {
  active: number
  pending: number
  phase: number
  allowed: boolean
  result: number
}

type Exports = {
  memory: WebAssembly.Memory
  buffer(): number
  abi(): number
  step(count: number): number
}

function connect(wasm: Exports) {
  if (wasm.abi() !== 1) throw Error('Incompatible stream kernel')
  const offset = wasm.buffer()
  let buffer = new Uint32Array(wasm.memory.buffer, offset, WIDTH * CAPACITY)
  function write(i: number, row: Row, event: number, argument: number) {
    if (buffer.buffer !== wasm.memory.buffer)
      buffer = new Uint32Array(wasm.memory.buffer, offset, WIDTH * CAPACITY)
    buffer[i] = row.active
    buffer[i + 1] = row.pending
    buffer[i + 2] = row.phase
    buffer[i + 3] = event
    buffer[i + 4] = argument
  }
  function read(i: number, row: Row) {
    row.active = buffer[i]
    row.pending = buffer[i + 1]
    row.phase = buffer[i + 2]
    row.result = buffer[i + 5]
  }
  function step(count: number) {
    if (wasm.step(count) !== 1) throw Error('Invalid stream command')
  }
  return {
    event(row: Row, event: number, argument = 0) {
      write(0, row, event, argument)
      step(1)
      read(0, row)
    },
    commit(rows: Row[]) {
      // Only dirty, complete slots enter this loop. No user callbacks while borrowed.
      for (let start = 0; start < rows.length; start += CAPACITY) {
        const size = Math.min(rows.length - start, CAPACITY)
        for (let i = 0; i < size; i++) {
          const row = rows[start + i]
          write(i * WIDTH, row, Commit, row.allowed ? 1 : 0)
        }
        step(size)
        for (let i = 0; i < size; i++) read(i * WIDTH, rows[start + i])
      }
    },
  }
}

// No pointers or engine data survive a batch. Share the scratch space in this realm.
export type Kernel = ReturnType<typeof connect>
let shared: Promise<Kernel> | undefined
export function kernel() {
  return (shared ??= WebAssembly.instantiate(bytes()).then(({ instance }) =>
    connect(instance.exports as Exports),
  ))
}
