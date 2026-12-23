// Publisher only. Parse the effect as TypeScript, never import or execute it.
import { parseSync } from 'rolldown/utils'
import { encodeStep } from './steps.mjs'

// Signed and unsigned i32 comparison opcodes, respectively.
const comparisons = {
  '===': [0x46, 0x46],
  '!==': [0x47, 0x47],
  '<': [0x48, 0x49],
  '>': [0x4a, 0x4b],
  '<=': [0x4c, 0x4d],
  '>=': [0x4e, 0x4f],
}
const binary = (node, op) => node.type === 'BinaryExpression' && node.operator === op
const zero = (node) => node.type === 'Literal' && node.value === 0
const numberType = (annotation) => annotation?.typeAnnotation.type === 'TSNumberKeyword'

function literal(node) {
  if (node.type === 'Literal' && Number.isInteger(node.value)) return node.value
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument.type === 'Literal' &&
    Number.isInteger(node.argument.value)
  )
    return -node.argument.value
}

// i32.const uses signed LEB128, including a sign bit in its last byte.
function constant(body, value) {
  body.push(0x41)
  while (value < -64 || value > 63) {
    body.push((value & 127) | 128)
    value >>= 7
  }
  body.push(value & 127)
}

function signature(program, fail) {
  const [item, extra] = program.body
  const fn = item?.declaration
  if (
    extra ||
    item?.type !== 'ExportDefaultDeclaration' ||
    fn.type !== 'FunctionDeclaration' ||
    fn.async ||
    fn.generator ||
    fn.typeParameters ||
    fn.id?.name === 'Math' ||
    fn.params.length !== 3 ||
    !numberType(fn.returnType)
  ) {
    fail(
      extra ?? item,
      'Expected only export default function (value: number, tick: number, parameter: number): number',
    )
  }
  const locals = new Map()
  for (const param of fn.params) {
    if (
      param.type !== 'Identifier' ||
      param.name === 'this' || // TypeScript erases this parameter, shifting the ABI.
      param.name === 'Math' ||
      locals.has(param.name) ||
      param.optional ||
      param.decorators.length ||
      !numberType(param.typeAnnotation)
    )
      fail(param, 'Use distinct plain number parameters without defaults, this or Math shadowing')
    locals.set(param.name, locals.size)
  }
  const [statement, next] = fn.body.body
  if (next || statement?.type !== 'ReturnStatement' || !statement.argument)
    fail(next ?? statement ?? fn, 'Expected a single return expression')
  return { locals, expression: statement.argument }
}

export function compileEffect(source, fileName = 'effect.ts') {
  return compileTargets(source, fileName).wasm
}

export function compileTargets(source, fileName) {
  function fail(node, reason) {
    const lines = source.slice(0, node?.start ?? 0).split(/\r\n|[\r\n\u2028\u2029]/)
    throw new SyntaxError(`${fileName}:${lines.length}:${lines.at(-1).length + 1} stream/effect: ${reason}`)
  }
  const parsed = parseSync(fileName, source, {
    lang: 'ts',
    sourceType: 'module',
    preserveParens: false,
    showSemanticErrors: true,
  })
  const error = parsed.errors[0]
  if (error) fail(error.labels[0], error.message)
  const { locals, expression } = signature(parsed.program, fail)
  const body = []
  const products = []

  // A remainder can be -0 and >>> can exceed INT32_MAX. Both are safe
  // in comparisons or under | 0, but neither is itself a signed i32 result.
  function operand(node) {
    if (binary(node, '>>>') && zero(node.right)) {
      emit(node.left)
      return 'unsigned'
    }
    if (binary(node, '%')) {
      const divisor = literal(node.right)
      if (!divisor || (divisor | 0) !== divisor) fail(node.right, 'Expected a nonzero i32 literal divisor')
      emit(node.left)
      constant(body, divisor)
      body.push(0x6f) // rem_s
      return 'signed'
    }
    emit(node)
    return literal(node) >= 0 ? 'either' : 'signed'
  }

  function condition(node) {
    if (node.type !== 'BinaryExpression' || !Object.hasOwn(comparisons, node.operator))
      fail(node, 'Expected an integer comparison in the condition')
    const kinds = [operand(node.left), operand(node.right)]
    const unsigned = kinds.includes('unsigned')
    if (unsigned && kinds.includes('signed')) fail(node, 'Cannot mix signed and unsigned comparison operands')
    body.push(comparisons[node.operator][unsigned ? 1 : 0])
  }

  function emit(node) {
    if (node.type === 'Identifier') {
      if (!locals.has(node.name)) fail(node, 'Unknown effect input ' + node.name)
      body.push(0x20, locals.get(node.name))
    } else if (node.type === 'Literal' || node.type === 'UnaryExpression') {
      const n = literal(node)
      if (!Object.is(n | 0, n)) fail(node, 'Expected a signed i32 literal')
      constant(body, n)
    } else if (node.type === 'ConditionalExpression') {
      // Both arms are pure and nontrapping, so eager select is safe.
      emit(node.consequent)
      emit(node.alternate)
      condition(node.test)
      body.push(0x1b)
    } else if (node.type === 'CallExpression') {
      const { callee } = node
      if (
        node.optional ||
        node.typeArguments ||
        node.arguments.length !== 2 ||
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.optional ||
        callee.object.type !== 'Identifier' ||
        callee.object.name !== 'Math' ||
        callee.property.type !== 'Identifier' ||
        callee.property.name !== 'imul'
      )
        fail(node, 'Only Math.imul(a, b) calls are supported')
      products.push(callee)
      emit(node.arguments[0])
      emit(node.arguments[1])
      body.push(0x6c)
    } else if (binary(node, '|') && zero(node.right)) {
      const inner = node.left
      if (binary(inner, '+') || binary(inner, '-')) {
        emit(inner.left)
        emit(inner.right)
        body.push(inner.operator === '+' ? 0x6a : 0x6b)
      } else operand(inner)
    } else
      fail(
        node,
        'Unsupported effect expression. Wrap sums and differences with | 0 and use Math.imul for products',
      )
  }

  emit(expression)
  const wasm = encodeStep(body)
  // The Wasm ABI converts all arguments to signed i32, in order, before
  // evaluating even a constant expression. Do the same in the JS target.
  const inputs = [...locals.keys()]
  let multiply = '__stream_imul'
  while (locals.has(multiply)) multiply += '_'
  let checked = source.slice(expression.start, expression.end)
  for (const callee of products.sort((a, b) => b.start - a.start)) {
    const from = callee.start - expression.start
    checked = checked.slice(0, from) + multiply + checked.slice(callee.end - expression.start)
  }
  const capture = products.length ? 'const ' + multiply + '=Math.imul;' : ''
  const convert = inputs.map((name) => name + '|=0;').join('')
  const js =
    capture + 'export default function(' + inputs.join(',') + '){' + convert + 'return (' + checked + ')}'
  return { wasm, js }
}
