// A closed expression grammar shared by the publisher and loader. Ship a real
// ES module plus its expression tree. Only byte-for-byte canonical output can
// be imported. Raw JS, closures and a second copy of Koota never enter the graph.
const binary = new Set(['+', '-', '*', '/', '%', '===', '!==', '>', '<', '>=', '<=', '&&', '||', '??'])
const math = new Set([
  'abs',
  'ceil',
  'floor',
  'max',
  'min',
  'round',
  'sign',
  'trunc',
  'sqrt',
  'pow',
  'sin',
  'cos',
  'hypot',
])
const unsafe = new Set(['constructor', 'prototype', '__proto__'])
const encode = (value) =>
  JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
function field(key) {
  if (typeof key !== 'string' || unsafe.has(key) || !/^[A-Za-z_$][\w$]*$/.test(key))
    throw Error('Invalid system field')
  return encode(key)
}
export function moduleText(program) {
  let budget = 2048
  function emit(term, depth = 0) {
    if (--budget < 0 || depth > 64 || !Array.isArray(term)) throw Error('Invalid system expression')
    const [op, a, b, c] = term
    const inner = (node) => emit(node, depth + 1)
    switch (op) {
      case 'input':
        return 'input'
      case 'literal':
        if (a === null || Number.isFinite(a) || typeof a === 'string' || typeof a === 'boolean')
          return '(' + encode(a) + ')'
        break
      case 'field':
        return inner(a) + '[' + field(b) + ']'
      case 'index':
        if (Number.isSafeInteger(b) && b >= 0) return inner(a) + '[' + b + ']'
        break
      case 'object':
        return '({' + a.map(([key, value]) => field(key) + ':' + inner(value)).join(',') + '})'
      case 'array':
        return '[' + a.map(inner).join(',') + ']'
      case 'if':
        return '(' + inner(a) + '?' + inner(b) + ':' + inner(c) + ')'
      case 'unary':
        if (['!', '-', '+'].includes(a)) return '(' + a + ' ' + inner(b) + ')'
        break
      case 'binary':
        if (binary.has(a)) return '(' + inner(b) + ' ' + a + ' ' + inner(c) + ')'
        break
      case 'math':
        if (math.has(a)) return 'Math.' + a + '(' + b.map(inner).join(',') + ')'
        break
    }
    throw Error('Unsupported pure system expression')
  }
  const expr = emit(program)
  const source = '//' + encode(program) + '\nexport default input=>' + expr + '\n'
  if (source.length > 65536) throw Error('Oversize system')
  return source
}

export async function loadSystem(bytes) {
  if (!bytes || bytes.length > 262144) throw Error('Missing or oversized system')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const source = moduleText(JSON.parse(text.slice(2, text.indexOf('\n'))))
  if (source !== text) throw Error('Invalid generated system module')
  const browser = typeof location !== 'undefined' && typeof URL.createObjectURL === 'function'
  const url = browser
    ? URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    : 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source)
  try {
    const module = await import(/* @vite-ignore */ url)
    return module.default
  } finally {
    if (browser) URL.revokeObjectURL(url)
  }
}
