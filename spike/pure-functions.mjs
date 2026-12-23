// Function directives opt into a narrower language than a trusted native module.
// Each function can depend only on scalar parameters and prior checked helpers.
// This is a build-time contract for authored code, not an untrusted JS sandbox.
import { parseSync, Visitor } from 'rolldown/utils'

const safeMath = new Set(['abs', 'ceil', 'floor', 'max', 'min', 'round', 'sign', 'trunc'])
const math = new Set(['+', '-', '*', '/', '%', '===', '!==', '>', '<', '>=', '<=', '&&', '||'])
const marker = (statement) => statement.directive === 'use stream'

export function inspectFunctions(file, text) {
  return checkedFunctions(file, text) !== false
}

// Compile from exactly the source checked here. TypeScript annotations alone
// do not protect an exported function from object coercion by a JS caller.
export function checkedFunctions(file, text, { native = false } = {}) {
  const { program, errors } = parseSync(file, text, { sourceType: 'module', checkSemanticErrors: true })
  function fail(node, reason = 'Unsupported expression in a pure function') {
    const lines = text.slice(0, node.start).split(/\r?\n/)
    throw Object.assign(Error(file + ':' + lines.length + ': ' + reason), {
      file,
      line: lines.length,
      column: lines.at(-1).length + 1,
      reason,
    })
  }
  const graph = program.body.find(marker)
  if (graph) {
    if (native) fail(graph, 'A module-level use stream directive belongs to the graph compiler')
    return false
  }
  // Look for opt-ins before deciding which syntax we support. An arrow,
  // method or nested function must not silently enter the trusted host path.
  let marked = false
  new Visitor({
    ExpressionStatement(statement) {
      if (marker(statement)) marked = true
    },
  }).visit(program)
  if (!marked) return false
  if (errors.length) fail(program, 'Invalid pure function module')
  const helpers = new Map()
  const intrinsics = new Set()
  const edits = []
  function name(n) {
    if (
      n?.type !== 'Identifier' ||
      n.name.startsWith('__stream_') ||
      ['Math', 'TypeError', 'this', 'constructor', '__proto__', 'prototype', 'undefined'].includes(n.name)
    )
      fail(n ?? program, 'Expected plain identifier')
    return n.name
  }
  function verify(fn, directive) {
    const scope = new Set()
    const bind = (n) => {
      const key = name(n)
      if (scope.has(key) || helpers.has(key)) fail(n, 'Shadowing is forbidden')
      scope.add(key)
    }
    if (fn.async || fn.generator) fail(fn)
    const guards = []
    for (const param of fn.params) {
      bind(param)
      const kind = param.typeAnnotation?.typeAnnotation.type
      if (
        param.optional ||
        param.decorators?.length ||
        (kind !== 'TSNumberKeyword' && kind !== 'TSBooleanKeyword')
      )
        fail(param, 'Expected an explicit number or boolean pure function parameter')
      guards.push(
        'typeof ' + param.name + ' !== "' + (kind === 'TSNumberKeyword' ? 'number' : 'boolean') + '"',
      )
    }
    // Helpers are local to the checked module. Guard only the entry points.
    if (directive && guards.length) {
      const { end } = directive
      edits.push([
        end,
        end,
        ';if (' + guards.join(' || ') + ') throw new TypeError("Invalid Stream scalar");',
      ])
    }
    function expression(n) {
      switch (n?.type) {
        case 'Literal':
          if (Number.isFinite(n.value) || typeof n.value === 'boolean') return
          break
        case 'Identifier':
          if (scope.has(name(n))) return
          break
        case 'ParenthesizedExpression':
          return expression(n.expression)
        case 'UnaryExpression':
          if (['!', '-', '+'].includes(n.operator)) return expression(n.argument)
          break
        case 'BinaryExpression':
        case 'LogicalExpression':
          if (math.has(n.operator)) {
            expression(n.left)
            return expression(n.right)
          }
          break
        case 'ConditionalExpression':
          expression(n.test)
          expression(n.consequent)
          return expression(n.alternate)
        case 'CallExpression': {
          const c = n.callee
          if (n.optional) fail(n)
          if (
            c.type === 'MemberExpression' &&
            !c.optional &&
            !c.computed &&
            c.object.type === 'Identifier' &&
            c.object.name === 'Math' &&
            safeMath.has(c.property.name)
          ) {
            intrinsics.add(c.property.name)
            edits.push([c.start, c.end, '__stream_' + c.property.name])
            n.arguments.forEach(expression)
            return
          }
          if (c.type === 'Identifier' && helpers.get(c.name) === n.arguments.length) {
            n.arguments.forEach(expression)
            return
          }
          break
        }
      }
      fail(n ?? fn)
    }
    if (fn.body.type !== 'BlockStatement') return expression(fn.body)
    const body = fn.body.body.filter((n) => !marker(n) && n.directive !== 'use strict')
    const result = body.pop()
    for (const n of body) {
      if (n.type !== 'VariableDeclaration' || n.kind !== 'const')
        fail(n, 'Only const locals and a final return are permitted')
      for (const d of n.declarations) {
        expression(d.init)
        bind(d.id)
      }
    }
    if (result?.type !== 'ReturnStatement') fail(fn, 'A final return is required')
    if (result.argument?.type !== 'ObjectExpression') return expression(result.argument)
    const keys = new Set()
    for (const p of result.argument.properties) {
      if (p.type !== 'Property' || p.computed || p.kind !== 'init' || p.method) fail(p)
      const key = name(p.key)
      if (keys.has(key)) fail(p)
      keys.add(key)
      expression(p.value)
    }
  }
  for (const n of program.body) {
    if (n.type === 'VariableDeclaration' && n.kind === 'const') {
      for (const d of n.declarations) {
        if (d.init?.type !== 'ArrowFunctionExpression' || d.init.body.type === 'BlockStatement') fail(d)
        verify(d.init)
        helpers.set(name(d.id), d.init.params.length)
      }
    } else if (n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration') {
      const directive = n.declaration.body.body.find(marker)
      if (!directive) fail(n, 'Expected a marked pure function')
      name(n.declaration.id)
      verify(n.declaration, directive)
    } else fail(n, 'Export a marked pure function or declare a local scalar helper')
  }
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, start) + replacement + text.slice(end)
  const bindings = [...intrinsics].map((key) => 'const __stream_' + key + '=Math.' + key + ';')
  return bindings.join('') + text
}
