// Trusted build input only. A native module has the host's full privileges.
// The shell, not the content head, selects the digest it is allowed to execute.
import { readFile } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import { basename, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import { checkedFunctions } from './pure-functions.mjs'
import { digest } from './plan.mjs'

// Pack one static loading group together. An authored JS import is a real
// dependency. No linking to ambient URLs, loading other chunks or runtime eval.
export async function nativeGroup(id, sources, requires = []) {
  if (!/^[a-zA-Z][\w.-]*$/.test(id)) throw Error('Invalid module group')
  const entries = Object.entries(sources).sort(([a], [b]) => a.localeCompare(b, 'en'))
  if (!entries.length || entries.some(([key]) => !/^[$a-zA-Z_][$\w]*$/.test(key)))
    throw Error('Invalid exports')
  const input = 'virtual:stream/' + id
  const checkedPackages = new Set()
  const keepKootaInHost = 'Keep Koota runtime imports in the host and pass values to native groups'
  const index = entries
    .map(([name, file]) => 'export * as ' + name + ' from ' + JSON.stringify(resolve(file)))
    .join('\n')
  const build = await rolldown({
    input,
    platform: 'browser',
    treeshake: true,
    plugins: [
      {
        name: 'stream-group',
        resolveId(source) {
          if (source === input) return '\0' + input
          // Type-only imports have already been erased. A self-contained
          // group would create its own runtime and incompatible trait identities.
          if (source === 'koota' || source.startsWith('koota/')) throw Error(keepKootaInHost)
        },
        async load(source) {
          if (source === '\0' + input) return index
          // Relative paths and aliases bypass bare specifier matching. Check
          // the owning package of each resolved runtime module as well.
          if (!isAbsolute(source)) return
          const manifest = findPackageJSON(pathToFileURL(source))
          // Node can return the file itself for a loose source outside a package.
          if (!manifest || basename(manifest) !== 'package.json' || checkedPackages.has(manifest)) return
          if (JSON.parse(await readFile(manifest, 'utf8')).name === 'koota') throw Error(keepKootaInHost)
          checkedPackages.add(manifest)
        },
        transform(text, file) {
          const marked = /\.stream\.[cm]?[jt]sx?$/.test(file)
          if (!marked && (!/\.[cm]?[jt]sx?$/.test(file) || !text.includes('use stream'))) return
          const checked = checkedFunctions(file, text, { native: true })
          if (checked !== false) return checked
          if (marked) throw Error('Missing pure function directive in ' + file)
        },
        resolveDynamicImport() {
          throw Error('Declare lazy modules as separate groups')
        },
      },
    ],
    onLog(level, log, warn) {
      if (log.code === 'UNRESOLVED_IMPORT' || log.code === 'EVAL') throw Error(log.message)
      warn(level, log)
    },
  })
  try {
    const { output } = await build.generate({ format: 'es', minify: true })
    const [chunk] = output
    if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
      throw Error('Expected a self-contained static module group')
    const bytes = new TextEncoder().encode(chunk.code)
    const names = entries.map(([name]) => name)
    const spec = {
      id,
      requires,
      variants: [{ capability: 'native.esm.v1', data: { names }, assets: [{ id: 'code', bytes }] }],
    }
    return {
      spec,
      pin: { id, hash: digest(bytes), names, size: bytes.length },
      files: entries.map(([, file]) => resolve(file)),
    }
  } finally {
    await build.close()
  }
}

// Compiler-generated bridge. Authoring stays ordinary TS, including named imports.
// Keep Vite's original module boundaries so classes retain identity across importers.
export async function groupBindings(groups, runtime) {
  const mapping = new Map()
  for (const group of groups) {
    for (const [i, file] of group.files.entries()) {
      if (mapping.has(file)) throw Error('Duplicate binding ' + file)
      const source = await readFile(file, 'utf8')
      const { transformSync, parseSync } = await import('rolldown/utils')
      const js = transformSync(file, source, { lang: 'ts', target: 'esnext' })
      if (js.errors.length) throw Error('Cannot compile ' + file)
      const names = []
      for (const node of parseSync(file + '.js', js.code).program.body) {
        if (node.type === 'ExportDefaultDeclaration' || node.type === 'ExportAllDeclaration')
          throw Error('Use named exports in ' + file)
        if (node.type !== 'ExportNamedDeclaration') continue
        if (node.declaration?.type === 'VariableDeclaration') {
          for (const part of node.declaration.declarations) names.push(part.id.name)
        } else if (node.declaration) names.push(node.declaration.id.name)
        else for (const e of node.specifiers) names.push(e.exported.name)
      }
      if (!names.length || names.some((name) => !name)) throw Error('Invalid binding exports in ' + file)
      mapping.set(
        file,
        'import { modules } from ' +
          JSON.stringify(runtime) +
          '\nexport const {' +
          names.join(',') +
          '} = modules.' +
          group.pin.names[i],
      )
    }
  }
  return {
    name: 'stream-closed-modules',
    enforce: 'pre',
    load(file) {
      return mapping.get(file)
    },
    config() {
      return { define: { 'import.meta.env.STREAM_NATIVE_PINS': JSON.stringify(groups.map((g) => g.pin)) } }
    },
  }
}
