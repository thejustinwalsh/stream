import { moduleText } from './system-module.mjs'

// Only the explicit, immutable data parameter is in scope. No author code is
// executed by the build. Every branch is checked, including unreachable code.
export function checkedSystem(fn, fail) {
  const input = fn?.params?.[0]
  if (
    fn?.type !== 'ArrowFunctionExpression' ||
    fn.async ||
    fn.params.length !== 1 ||
    input.type !== 'Identifier' ||
    input.optional ||
    !input.typeAnnotation ||
    input.name === 'Math'
  )
    fail(fn, 'System needs an inline arrow with one typed data parameter')
  function lower(n) {
    switch (n?.type) {
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'ParenthesizedExpression':
        return lower(n.expression)
      case 'Identifier':
        if (n.name === input.name) return ['input']
        break
      case 'Literal':
        return ['literal', n.value]
      case 'MemberExpression':
        if (n.optional) break
        if (!n.computed && n.property.type === 'Identifier')
          return ['field', lower(n.object), n.property.name]
        if (n.computed && n.property.type === 'Literal') return ['index', lower(n.object), n.property.value]
        break
      case 'ArrayExpression':
        return ['array', n.elements.map(lower)]
      case 'ObjectExpression': {
        const seen = new Set()
        return [
          'object',
          n.properties.map((p) => {
            const key = p.key?.name ?? p.key?.value
            if (p.type !== 'Property' || p.computed || p.method || p.kind !== 'init' || seen.has(key))
              fail(p, 'Expected unique static system fields')
            seen.add(key)
            return [key, lower(p.value)]
          }),
        ]
      }
      case 'ConditionalExpression':
        return ['if', lower(n.test), lower(n.consequent), lower(n.alternate)]
      case 'UnaryExpression':
        return ['unary', n.operator, lower(n.argument)]
      case 'BinaryExpression':
      case 'LogicalExpression':
        return ['binary', n.operator, lower(n.left), lower(n.right)]
      case 'CallExpression': {
        const c = n.callee
        if (
          !n.optional &&
          c.type === 'MemberExpression' &&
          !c.computed &&
          !c.optional &&
          c.object.type === 'Identifier' &&
          c.object.name === 'Math'
        )
          return ['math', c.property.name, n.arguments.map(lower)]
        break
      }
    }
    fail(n ?? fn, 'Unsupported System expression. Use only the input, pure math and data literals.')
  }
  const program = lower(fn.body)
  try {
    return moduleText(program)
  } catch (error) {
    fail(fn, error.message)
  }
}
