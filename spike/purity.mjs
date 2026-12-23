// Shared by the editor rule and CLI. Build a closed set of operations from
// *all* branches first. Nothing here imports or evaluates an author's JS.
import { readFileSync, lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseSync } from 'rolldown/utils'
import { compileEffect } from './effect-compiler.mjs'
import { checkedSystem } from './system-compiler.mjs'

const koota = ['trait', 'required', 'f16', 'f32', 'f64', 'i8', 'i16', 'i32', 'u8', 'u16', 'u32']
const policies = ['LiveUpdate', 'DeferredUpdate', 'NextFrame']
const stream = [
  ...koota,
  'defineStream',
  'Requires',
  'Alongside',
  'Asset',
  'On',
  ...policies,
  'Window',
  'Impulse',
  'Surface',
  'Effect',
  'System',
]
const legacy = ['game', 'feature', 'asset', 'requires', 'attach', 'surface', 'impulse']
const legacyFile = fileURLToPath(new URL('./index.mjs', import.meta.url))
const numeric = new Set(['abs', 'ceil', 'floor', 'max', 'min', 'round', 'sign', 'trunc'])
const reserved = new Set(['Math', 'Uint8Array', 'URL', '__proto__', 'constructor', 'prototype'])
const binary = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '===': (a, b) => a === b,
  '!==': (a, b) => a !== b,
}
const constant = (value) => () => value
const member = (node) => node?.type === 'MemberExpression' && !node.computed && !node.optional
const named = (node, name) => node?.type === 'Identifier' && node.name === name

function diagnostic(file, text) {
  return (node, reason) => {
    const lines = text.slice(0, node?.start ?? 0).split(/\r\n|[\r\n\u2028\u2029]/)
    const line = lines.length,
      column = lines.at(-1).length + 1
    const message = file + ':' + line + ':' + column + ' stream/pure-graph: ' + reason
    throw Object.assign(new Error(message), { file, line, column, reason })
  }
}

function intrinsic(names, name, node, fail) {
  if (!names.includes(name))
    fail(node, 'Only graph constructors may be imported here. Move ' + name + ' to the host.')
  if (policies.includes(name)) return { read: (ctx) => ctx.api[name] }
  if (name === 'Asset')
    return {
      name,
      call(ctx, [fields]) {
        const type = ctx.assetTypes.get(fields?.source)
        return ctx.api.Asset(type && fields.type === undefined ? { ...fields, type } : fields)
      },
    }
  if (name === 'asset')
    return {
      name,
      call: (ctx, [id, source, type = ctx.assetTypes.get(source)]) => ctx.api.asset(id, source, type),
    }
  return { name, call: (ctx, values) => ctx.api[name](...values) }
}

function importPath(specifier, file, node, fail) {
  if (specifier === 'koota') return koota
  if (specifier === '@automata-pinata/stream') return stream
  if (specifier === pathToFileURL(legacyFile).href) return legacy
  if (!/^\.\.?\/.+\.[cm]?[jt]s$/.test(specifier))
    fail(node, 'Expected an explicit relative graph module, got ' + specifier)
  const path = resolve(dirname(file), specifier)
  return path === legacyFile ? legacy : path
}

function inside(root, file) {
  const path = relative(root, file)
  return !isAbsolute(path) && path.split(sep).every((part) => part && !part.startsWith('.'))
}

// A source module cannot grant itself access to another asset directory.
// Check both spellings, then open the canonical file exactly once, including
// for new URL() declarations and assets passed through a helper.
function assetFile(value, file, node, fail) {
  if (
    !/^\.\.?\//.test(value) ||
    /[?#\\%\0]/.test(value) ||
    !/\.(?:bin|f32|json|txt|csv|glb|gltf|png|jpe?g|gif|webp|avif|ktx2|wav|mp3|ogg|opus|m4a|mp4|webm|woff2?)$/i.test(
      value,
    )
  )
    fail(node, 'Expected a relative, non-executable asset file')
  const path = resolve(dirname(file), value)
  return (ctx) => {
    if (ctx.assets.has(path)) return ctx.assets.get(path)
    const actual = realpathSync(path)
    if (!ctx.assetRoots.some((root) => inside(root, actual)) || !lstatSync(path).isFile())
      fail(node, 'Expected a regular asset file inside an approved asset root')
    const bytes = readFileSync(actual)
    ctx.assets.set(path, bytes)
    return bytes
  }
}

function assetImport(node, file, fail) {
  const [spec, extra] = node.specifiers
  const [attr, other] = node.attributes
  const type = attr.value.value
  if (
    extra ||
    spec?.type !== 'ImportDefaultSpecifier' ||
    other ||
    (attr.key.name ?? attr.key.value) !== 'type' ||
    type === 'module' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(type)
  )
    fail(node, 'Expected one default asset import with a valid asset type')
  if (type === 'json' && !node.source.value.endsWith('.json')) fail(node, 'Expected a JSON asset file')
  const read = assetFile(node.source.value, file, node, fail)
  return {
    read(ctx) {
      const file = read(ctx)
      const bytes = new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
      if (type === 'bytes') return bytes
      if (type === 'json') {
        try {
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        } catch {
          fail(node, 'Invalid imported JSON asset')
        }
      }
      // Each binding gets its own identity without copying the file. Types
      // follow aliases and helper parameters, never properties on user data.
      const source = bytes.subarray()
      ctx.assetTypes.set(source, type)
      return source
    },
  }
}

// Only operand identifiers can refer to the factory's explicit inputs. Never
// substitute property names, callees, types, comments, or a step's own locals.
function captures(step, env) {
  const locals = new Set(step.params.map((param) => param.name))
  const inputs = []
  function visit(node) {
    if (!node) return
    if (node.type === 'Identifier') {
      const binding = env.get(node.name)
      if (binding?.input && !locals.has(node.name)) inputs.push({ node, binding })
    } else if (node.type === 'ParenthesizedExpression') visit(node.expression)
    else if (node.type === 'UnaryExpression') visit(node.argument)
    else if (node.type === 'BinaryExpression') {
      visit(node.left)
      visit(node.right)
    } else if (node.type === 'ConditionalExpression') {
      visit(node.test)
      visit(node.consequent)
      visit(node.alternate)
    } else if (node.type === 'CallExpression') node.arguments.forEach(visit)
  }
  visit(step.expression ? step.body : step.body.body[0]?.argument)
  return inputs
}

function checkedStep(step, text, env, fail) {
  if (step.type !== 'ArrowFunctionExpression' || step.async || step.typeParameters || !step.returnType)
    fail(step, 'Effect.step must be an inline, synchronous arrow with explicit number types')
  const signature = text.slice(step.start, step.returnType.end)
  const inputs = captures(step, env)
  function compile(ctx) {
    let start = step.body.start
    let body = ''
    for (const { node, binding } of inputs) {
      const value = ctx ? binding.read(ctx) : 1
      if (!Number.isInteger(value) || (value | 0) !== value)
        fail(node, 'Expected a signed i32 graph input for ' + node.name)
      body += text.slice(start, node.start) + '(' + value + ')'
      start = node.end
    }
    body += text.slice(start, step.body.end)
    const block = step.expression ? '{ return (' + body + ') }' : body
    const source = 'export default function ' + signature + ' ' + block
    try {
      compileEffect(source)
    } catch (error) {
      fail(step, 'Effect.step: ' + error.message.replace(/^.* stream\/effect: /, ''))
    }
    return source
  }
  // Inspect every branch with a nonzero i32 stand-in before selecting anything.
  // Check the actual literals again, including divisor and signedness rules.
  const checked = compile()
  return inputs.length ? compile : constant(checked)
}

// A binding is either a readable constant or a statically selected callee.
// Functions, modules and host objects are never available as dynamic dispatch.
function expressions(file, text, fail) {
  function lookup(node, env) {
    if (node?.type !== 'Identifier' || !env.has(node.name))
      fail(
        node,
        'Unknown graph binding ' +
          (node?.name ?? node?.type) +
          '. Pass data explicitly or use a pure helper.',
      )
    return env.get(node.name)
  }

  function callee(node, env) {
    if (node.type === 'Identifier') {
      const fn = lookup(node, env)
      if (!fn.call) fail(node, 'Dynamic calls through ' + node.name + ' are not supported')
      return fn
    }
    if (member(node)) {
      const key = node.property.name
      if (named(node.object, 'Math') && numeric.has(key))
        return {
          call: (_, args) => {
            if (!args.every(Number.isFinite)) fail(node, 'Math helpers need finite numbers')
            return Math[key](...args)
          },
        }
      if (named(node.object, 'Uint8Array') && key === 'of')
        return {
          call: (_, args) => {
            if (!args.every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
              fail(node, 'Expected literal bytes')
            return Uint8Array.of(...args)
          },
        }
      if (key === 'feature') {
        const game = lookup(node.object, env)
        if (game.registry) return { call: (ctx, args, locals) => game.read(ctx, locals).feature(...args) }
      }
      fail(
        node,
        'Unapproved graph call ' +
          (node.object.name ?? '?') +
          '.' +
          key +
          '. Keep I/O, clocks, randomness and world access in the host.',
      )
    }
    fail(node, 'Computed calls and callbacks cannot enter the graph')
  }

  function effectArgument(node, env) {
    const [input] = node.arguments
    if (
      node.optional ||
      node.typeArguments ||
      node.arguments.length !== 1 ||
      input.type !== 'ObjectExpression'
    )
      fail(node, 'Expected Effect({ step, parameter?, output?, order? })')
    let step
    let parameter
    let output
    let order
    for (const prop of input.properties) {
      if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method || prop.computed)
        fail(prop, 'Expected static Effect fields')
      const key = prop.key.name ?? prop.key.value
      if (key === 'step' && !step) step = checkedStep(prop.value, text, env, fail)
      else if (key === 'parameter' && !parameter) parameter = read(prop.value, env)
      else if (key === 'output' && !output) output = read(prop.value, env)
      else if (key === 'order' && !order) order = read(prop.value, env)
      else fail(prop, 'Unknown or duplicate Effect field ' + key)
    }
    if (!step) fail(input, 'Missing Effect.step')
    return (ctx, locals) => ({
      step: step(ctx),
      parameter: parameter ? parameter(ctx, locals) : 0,
      ...(output && { output: output(ctx, locals) }),
      ...(order && { order: order(ctx, locals) }),
    })
  }

  function read(node, env) {
    if (!node) fail(node, 'Expected a graph expression')
    switch (node.type) {
      case 'Literal':
        if (
          node.value === null ||
          ['boolean', 'string'].includes(typeof node.value) ||
          Number.isFinite(node.value)
        )
          return constant(node.value)
        break
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'ParenthesizedExpression':
        return read(node.expression, env)
      case 'Identifier': {
        const binding = lookup(node, env)
        if (!binding.read) fail(node, 'Functions cannot be stored in graph data')
        return binding.registry
          ? Object.assign((ctx, locals) => binding.read(ctx, locals), { registry: binding.registry })
          : binding.read
      }
      case 'MemberExpression': {
        if (!member(node) || node.object.type !== 'Identifier') break
        const game = lookup(node.object, env)
        if (!game.registry) break
        const key = node.property.name
        if (reserved.has(key) || (game.registry.keys && !game.registry.keys.has(key)))
          fail(node, 'Unknown Stream trait ' + key)
        // The compiler exposes only the checked registry here, never the
        // host connection, trait properties, or general object traversal.
        return (ctx, locals) => {
          const { members } = game.read(ctx, locals)
          if (!Object.hasOwn(members, key)) fail(node, 'Unknown Stream trait ' + key)
          return members[key]
        }
      }
      case 'ArrayExpression': {
        const items = node.elements.map((item) => read(item, env))
        return (ctx, locals) => items.map((item) => item(ctx, locals))
      }
      case 'ObjectExpression': {
        const keys = new Set()
        const fields = node.properties.map((prop) => {
          if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method)
            fail(prop, 'Use static data fields without accessors, spreads or methods')
          if (prop.computed) {
            const input = lookup(prop.key, env)
            if (!input.input) fail(prop, 'A dynamic field name must be an explicit graph input')
            return [input.read, read(prop.value, env)]
          }
          const key = prop.key.name ?? prop.key.value
          if (typeof key !== 'string' || reserved.has(key) || keys.has(key))
            fail(prop, 'Invalid or duplicate graph field ' + key)
          keys.add(key)
          return [key, read(prop.value, env)]
        })
        const recordOf = (ctx, locals) => {
          const record = {}
          for (const [field, value] of fields) {
            const key = typeof field === 'string' ? field : field(ctx, locals)
            if (typeof key !== 'string' || reserved.has(key) || Object.hasOwn(record, key))
              fail(node, 'Invalid or duplicate input field name')
            record[key] = value(ctx, locals)
          }
          return record
        }
        return Object.assign(recordOf, { fields: keys.size === fields.length ? keys : undefined })
      }
      case 'ConditionalExpression': {
        const test = read(node.test, env),
          yes = read(node.consequent, env),
          no = read(node.alternate, env)
        return (ctx, locals) => (test(ctx, locals) ? yes : no)(ctx, locals)
      }
      case 'UnaryExpression': {
        const value = read(node.argument, env)
        if (node.operator === '!') return (ctx, locals) => !value(ctx, locals)
        if (node.operator !== '-' && node.operator !== '+') break
        return (ctx, locals) => {
          const n = value(ctx, locals)
          if (!Number.isFinite(n)) fail(node, 'Expected a finite number')
          return node.operator === '-' ? -n : n
        }
      }
      case 'BinaryExpression': {
        if (!Object.hasOwn(binary, node.operator)) break
        const left = read(node.left, env),
          right = read(node.right, env)
        return (ctx, locals) => {
          const a = left(ctx, locals),
            b = right(ctx, locals)
          if (!Number.isFinite(a) || !Number.isFinite(b))
            fail(node, 'Graph arithmetic requires finite numbers')
          const result = binary[node.operator](a, b)
          if (typeof result === 'number' && !Number.isFinite(result))
            fail(node, 'Non-finite graph arithmetic')
          return result
        }
      }
      case 'NewExpression': {
        const [path, base] = node.arguments
        if (
          !named(node.callee, 'URL') ||
          node.arguments.length !== 2 ||
          path.type !== 'Literal' ||
          typeof path.value !== 'string' ||
          !/^\.\.?\//.test(path.value) ||
          !member(base) ||
          base.property.name !== 'url' ||
          base.object.type !== 'MetaProperty' ||
          base.object.meta.name !== 'import' ||
          base.object.property.name !== 'meta'
        )
          fail(node, 'Only new URL(relativePath, import.meta.url) is supported')
        return assetFile(path.value, file, node, fail)
      }
      case 'CallExpression': {
        const fn = callee(node.callee, env)
        if (fn.name === 'System' && (node.arguments.length !== 1 || node.optional))
          fail(node, 'Expected System(input => value)')
        const args =
          fn.name === 'Effect'
            ? [effectArgument(node, env)]
            : fn.name === 'System'
              ? [constant(checkedSystem(node.arguments[0], fail))]
              : node.arguments.map((arg) => read(arg, env))
        if (fn.arity !== undefined && fn.arity !== args.length) fail(node, 'Helper argument count mismatch')
        const run = (ctx, locals) => {
          if (--ctx.remaining < 0) fail(node, 'Graph exceeded the call budget')
          return fn.call(
            ctx,
            args.map((arg) => arg(ctx, locals)),
            locals,
          )
        }
        if (fn.name !== 'defineStream') return run
        if (args.length < 1 || args.length > 2) fail(node, 'Expected defineStream(traits, options?)')
        return Object.assign(run, { registry: { keys: args[0].fields } })
      }
    }
    fail(
      node,
      'Unsupported ' + node.type + ' in a pure graph. Use explicit inputs and immutable expressions.',
    )
  }
  return read
}

function compileModule(file, text, load, steps) {
  const fail = diagnostic(file, text)
  const parsed = parseSync(file, text, { sourceType: 'module', checkSemanticErrors: true })
  const error = parsed.errors[0]
  if (error) fail(error.labels?.[0], error.message)
  const env = new Map(),
    exports = new Map()
  const read = expressions(file, text, fail)
  function bind(scope, id, binding) {
    if (id?.type !== 'Identifier' || reserved.has(id.name) || scope.has(id.name))
      fail(id, 'Expected a unique name without shadowing: ' + (id?.name ?? 'pattern'))
    scope.set(id.name, binding)
  }
  function addImport(node) {
    if (node.importKind === 'type') return
    if (node.attributes?.length) return bind(env, node.specifiers[0]?.local, assetImport(node, file, fail))
    if (!node.specifiers.length) fail(node, 'Side-effect imports are not supported')
    const location = importPath(node.source.value, file, node.source, fail)
    const linked = Array.isArray(location) ? null : load(location, node, fail)
    for (const spec of node.specifiers) {
      if (spec.importKind === 'type') continue
      if (spec.type !== 'ImportSpecifier') fail(spec, 'Use a named graph import')
      const name = spec.imported.name
      const binding = linked ? linked.get(name) : intrinsic(location, name, spec, fail)
      if (!binding) fail(spec, 'Unknown graph export ' + name)
      bind(env, spec.local, binding)
    }
  }
  function helper(node, factory = false) {
    if (node.async || node.generator || (node.id && node.type === 'FunctionExpression'))
      fail(node, 'Expected a synchronous graph helper')
    const scope = new Map(env)
    if (factory && node.params.length) {
      const [inputs] = node.params
      if (node.params.length !== 1 || inputs.type !== 'ObjectPattern')
        fail(inputs, 'A graph factory takes one destructured record of explicit inputs')
      for (const prop of inputs.properties) {
        if (prop.type !== 'Property' || prop.computed || prop.key.type !== 'Identifier')
          fail(prop, 'Expected a named graph input')
        const key = prop.key.name
        bind(scope, prop.value, {
          input: true,
          read: (ctx) => {
            if (!ctx.inputs.has(key)) fail(prop, 'Missing graph input ' + key)
            return ctx.inputs.get(key)
          },
        })
      }
    } else node.params.forEach((param, i) => bind(scope, param, { read: (_, locals) => locals[i] }))
    const body = node.body.type === 'BlockStatement' ? [...node.body.body] : []
    const output =
      node.body.type === 'BlockStatement' ? body.pop() : { type: 'ReturnStatement', argument: node.body }
    if (output?.type !== 'ReturnStatement' || !output.argument)
      fail(node, 'A helper must return one expression')
    const initializers = []
    for (const line of body) {
      if (line.type !== 'VariableDeclaration' || line.kind !== 'const')
        fail(line, 'Helpers allow local const bindings and one return')
      for (const d of line.declarations) {
        const index = node.params.length + initializers.length
        const init = read(d.init, scope)
        initializers.push(init)
        bind(scope, d.id, { registry: init.registry, read: (_, locals) => locals[index] })
      }
    }
    const result = read(output.argument, scope)
    return {
      arity: node.params.length,
      call(ctx, locals) {
        for (const init of initializers) locals.push(init(ctx, locals))
        return result(ctx, locals)
      },
    }
  }
  function declare(node, published) {
    const put = (id, binding) => {
      bind(env, id, binding)
      if (published) exports.set(id.name, binding)
    }
    if (node.type === 'FunctionDeclaration') return put(node.id, helper(node))
    if (['TSInterfaceDeclaration', 'TSTypeAliasDeclaration'].includes(node.type)) return
    if (node.type !== 'VariableDeclaration' || node.kind !== 'const')
      fail(node, 'Use const declarations or synchronous functions in graph modules')
    for (const d of node.declarations) {
      if (['ArrowFunctionExpression', 'FunctionExpression'].includes(d.init?.type)) {
        put(d.id, helper(d.init))
        continue
      }
      const init = read(d.init, env)
      const index = steps.push(init) - 1
      if (d.id.type === 'ObjectPattern' && init.registry && d.id.properties.length === 1) {
        const prop = d.id.properties[0]
        if (prop.type === 'Property' && !prop.computed && prop.key.name === 'feature') {
          put(prop.value, { call: (ctx, args) => ctx.values[index].feature(...args) })
          continue
        }
      }
      put(d.id, { registry: init.registry, read: (ctx) => ctx.values[index] })
    }
  }
  for (const node of parsed.program.body) {
    if (node.type === 'ImportDeclaration') addImport(node)
    else if (node.type === 'ExportDefaultDeclaration') {
      if (exports.has('default')) fail(node, 'Duplicate default export')
      const declaration = node.declaration
      if (['FunctionDeclaration', 'ArrowFunctionExpression'].includes(declaration.type)) {
        const factory = helper(declaration, true)
        exports.set('default', { read: (ctx) => factory.call(ctx, Array(factory.arity)) })
      } else exports.set('default', { read: read(declaration, env) })
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.exportKind === 'type') continue
      if (!node.declaration) fail(node, 'Use a direct named declaration')
      declare(node.declaration, true)
    } else if (node.type === 'ExpressionStatement' && ['use stream', 'use strict'].includes(node.directive))
      continue
    else declare(node, false)
  }
  return exports
}

export function inspectGraph(filename, sourceText, assetRoots = [dirname(resolve(filename))]) {
  const cache = new Map(),
    steps = []
  function load(path, node, fail) {
    if (cache.has(path)) {
      if (!cache.get(path)) fail(node, 'Circular graph import ' + path)
      return cache.get(path)
    }
    const reject = fail ?? diagnostic(path, sourceText ?? '')
    if (cache.size >= 128) reject(node, 'Too many graph modules')
    cache.set(path, null)
    let text
    try {
      if (!node && sourceText !== undefined) text = sourceText
      else {
        if (
          !lstatSync(path).isFile() ||
          (node && !inside(realpathSync(dirname(resolve(filename))), realpathSync(path)))
        )
          reject(node, 'Expected a regular graph module in the entry directory')
        text = readFileSync(path, 'utf8')
      }
    } catch (error) {
      reject(node, error.message)
    }
    const exports = compileModule(path, text, load, steps)
    cache.set(path, exports)
    return exports
  }
  const entry = load(resolve(filename))
  return (api, inputs = new Map()) => {
    if (!entry.has('default')) throw Error('Missing default game export')
    const roots = assetRoots.map((root) => {
      const path = realpathSync(root)
      if (!lstatSync(path).isDirectory()) throw Error('Expected an asset root directory')
      return path
    })
    const ctx = {
      api,
      inputs,
      assetRoots: roots,
      assets: new Map(),
      assetTypes: new WeakMap(),
      values: [],
      remaining: 10000,
    }
    for (const step of steps) ctx.values.push(step(ctx))
    return entry.get('default').read(ctx)
  }
}
