// Opt-in interface for trusted publisher-built integer systems. One function,
// no imports, state, memory, calls or loops. Narrower than general WebAssembly.
const prefix = Uint8Array.of(
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0, // magic and version
  1,
  8,
  1,
  96,
  3,
  127,
  127,
  127,
  1,
  127, // (i32,i32,i32) -> i32
  3,
  2,
  1,
  0, // one function of type 0
  7,
  8,
  1,
  4,
  115,
  116,
  101,
  112,
  0,
  0, // only export is step
  10, // code section
)
function check(ok) {
  if (!ok) throw Error('Invalid Stream integer system')
}

// Build input contains instructions only. The host supplies the exact ABI,
// validates the resulting module and accepts the same subset as the reader.
export function encodeStep(body) {
  check(body.length > 0 && body.length < 2048)
  const size = (n) => (n < 128 ? [n] : [128 | (n & 127), n >>> 7])
  const code = [1, ...size(body.length + 2), 0, ...body, 0x0b]
  const bytes = Uint8Array.from([...prefix, ...size(code.length), ...code])
  compileStep(bytes, 0)
  return bytes
}

function i32(value) {
  check(Number.isInteger(value) && (value | 0) === value)
  return value
}

function checkOutput(output) {
  check(typeof output === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(output))
}

export const integerSteps = Object.freeze({
  'step.i32.v1': ({ data }) => i32(data),
  'step.i32.v2': ({ data }) => {
    check(data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 3)
    checkOutput(data.output)
    i32(data.order)
    i32(data.parameter)
    return data
  },
})

// Independent writers must explicitly agree on an order. Neither feature
// order nor Requires edges are a tie-breaker for a named calculation.
export function checkOutputOrders(steps) {
  const seen = new Set()
  for (const { output, order } of steps) {
    if (output === undefined) continue
    const key = output + '/' + order
    if (seen.has(key)) throw Error('Duplicate Stream output order ' + key)
    seen.add(key)
  }
}

// The caller receives only a callable. Keep our own snapshot of the verified
// instructions so a recycled fetch buffer cannot change a later composition.
const programs = new WeakMap()
export function compileStep(bytes, parameter) {
  integerSteps['step.i32.v1']({ data: parameter })
  check(bytes instanceof Uint8Array && bytes.length <= 2048 && prefix.every((b, i) => bytes[i] === b))
  bytes = new Uint8Array(bytes)
  check(WebAssembly.validate(bytes))
  let i = prefix.length
  function number() {
    let v = 0
    for (let shift = 0; shift < 35; shift += 7) {
      check(i < bytes.length)
      const b = bytes[i++]
      v |= (b & 127) << shift
      if (b < 128) return v
    }
    throw Error('Invalid system integer')
  }
  check(number() === bytes.length - i)
  check(number() === 1 && number() === bytes.length - i)
  check(number() === 0) // no non-argument locals
  const start = i
  let constant = false
  while (i < bytes.length - 1) {
    const op = bytes[i++]
    // Signed or unsigned remainder requires a nonzero immediate divisor.
    if (op === 0x6f || op === 0x70) check(constant)
    else if (op === 0x41) {
      constant = number() !== 0
      continue
    } else if (op === 0x20) check(number() < 3)
    else
      check(
        op === 0x1b || (op >= 0x45 && op <= 0x4f) || (op >= 0x67 && op <= 0x6c) || (op >= 0x71 && op <= 0x78),
      )
    constant = false
  }
  check(i === bytes.length - 1 && bytes[i] === 0x0b)
  const { step } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
  const run = (value, tick) => step(value, tick, parameter)
  programs.set(run, { body: bytes.subarray(start, i), parameter })
  return run
}

const buffers = new WeakMap()
export function createStepBuffer(capacity) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 0x1fffffff)
    throw RangeError('Invalid step capacity')
  const pages = Math.ceil(capacity / 16384)
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages })
  const values = new Int32Array(memory.buffer, 0, capacity)
  buffers.set(values, memory)
  return values
}

function checkBatch(values, count) {
  if (!buffers.has(values)) throw TypeError('Expected a Stream step buffer')
  if (!Number.isInteger(count) || count < 0 || count > values.length) throw RangeError('Invalid step count')
}

// Host-only code generation. A leaf cannot access this memory or issue
// calls. Only the fixed loop below can touch the host's numeric column.
function leb(n, signed = false) {
  const bytes = []
  while (true) {
    const byte = n & 127
    n >>= 7
    if (signed ? n === (byte & 64 ? -1 : 0) : n === 0) return [...bytes, byte]
    bytes.push(byte | 128)
  }
}
function block(target, body) {
  target.push(...leb(body.length))
  for (const b of body) target.push(b)
}
function section(target, id, body) {
  target.push(id)
  block(target, body)
}

// (count,tick) -> void. The front end bounds count before the first write.
// Work backwards so each lane reads and writes exactly once.
const batchBody = [
  0, // locals
  0x20,
  0,
  0x04,
  0x40,
  0x03,
  0x40, // if count, loop
  0x20,
  0,
  0x41,
  1,
  0x6b,
  0x22,
  0, // --count
  0x41,
  2,
  0x74, // store address
  0x20,
  0,
  0x41,
  2,
  0x74,
  0x28,
  2,
  0, // i32.load(count << 2)
  0x20,
  1,
  0x10,
  0,
  0x36,
  2,
  0, // step(value,tick), i32.store
  0x20,
  0,
  0x0d,
  0, // continue while count
  0x0b,
  0x0b,
  0x0b,
]
function fuse(parts, memory) {
  // step(value,tick) uses local 2 for the parameter. Each checked body
  // starts with an empty stack, consumes only locals and leaves one i32.
  const scalar = [1, 1, 127]
  for (const { body, parameter } of parts) {
    if (scalar.length > 3) scalar.push(0x21, 0) // previous output becomes the next value
    scalar.push(0x41, ...leb(parameter, true), 0x21, 2, ...body)
  }
  scalar.push(0x0b)
  const module = [...prefix.subarray(0, 8)]
  const types = [memory ? 2 : 1, 96, 2, 127, 127, 1, 127]
  if (memory) types.push(96, 2, 127, 127, 0)
  section(module, 1, types)
  if (memory) section(module, 2, [1, 1, 109, 1, 98, 2, 0, 1]) // import m.b, memory >= one page
  section(module, 3, memory ? [2, 0, 1] : [1, 0])
  const exports = [memory ? 2 : 1, 4, 115, 116, 101, 112, 0, 0] // step
  if (memory) exports.push(5, 98, 97, 116, 99, 104, 0, 1) // batch
  section(module, 7, exports)
  const functions = [memory ? 2 : 1]
  block(functions, scalar)
  if (memory) block(functions, batchBody)
  section(module, 10, functions)
  const compiled = new WebAssembly.Module(Uint8Array.from(module))
  return new WebAssembly.Instance(compiled, { m: { b: memory } }).exports
}

export function composeSteps(steps, values) {
  if (values !== undefined) checkBatch(values, 0)
  const memory = buffers.get(values)
  const parts = steps.map((fn) => {
    const part = programs.get(fn)
    check(part)
    return part
  })
  // Bound the size of each compiled function even for an oversized plan.
  const groups = []
  let start = 0,
    size = 0
  for (let i = 0; i < parts.length; i++) {
    if (size + parts[i].body.length + 10 > 65536) {
      groups.push(fuse(parts.slice(start, i), memory))
      start = i
      size = 0
    }
    size += parts[i].body.length + 10
  }
  if (start < parts.length) groups.push(fuse(parts.slice(start), memory))
  const step =
    groups.length === 1
      ? groups[0].step
      : (value, tick) => {
          for (let i = 0; i < groups.length; i++) value = groups[i].step(value, tick)
          return value
        }
  function stepBatch(tick, count = values?.length) {
    checkBatch(values, count)
    for (let i = 0; i < groups.length; i++) groups[i].batch(count, tick)
    return values
  }
  return { step, stepBatch }
}

// Only the legacy, unnamed stream uses the projected dependency order.
// A caller-owned column belongs to one output and can never alias another.
export function composeOutputs(systems, stepBuffer, stepBuffers = {}) {
  const buffers = new Map([[undefined, stepBuffer]])
  const used = new Set([stepBuffer])
  for (const [name, buffer] of Object.entries(stepBuffers)) {
    checkOutput(name)
    checkBatch(buffer, 0)
    if (used.has(buffer)) throw TypeError('Stream outputs require distinct step buffers')
    used.add(buffer)
    buffers.set(name, buffer)
  }
  checkOutputOrders(systems)
  const groups = new Map([[undefined, []]])
  for (const system of systems) {
    if (!groups.has(system.output)) groups.set(system.output, [])
    groups.get(system.output).push(system)
  }
  const programs = new Map()
  for (const [name, group] of groups) {
    if (name !== undefined) group.sort((a, b) => a.order - b.order)
    programs.set(
      name,
      composeSteps(
        group.map((item) => item.step),
        buffers.get(name),
      ),
    )
  }
  function program(name) {
    const result = programs.get(name)
    if (!result) throw Error('Unknown Stream output ' + name)
    return result
  }
  return {
    step: (value, tick, output) => program(output).step(value, tick),
    stepBatch: (tick, count, output) => program(output).stepBatch(tick, count),
  }
}
