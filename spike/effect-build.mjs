import { minifySync } from 'rolldown/utils'
import { compileTargets } from './effect-compiler.mjs'

// The checked source is a single closed function. Transform that same
// snapshot without resolving modules, loading a project config or running it.
export function buildEffect(source, fileName = 'effect.ts') {
  const { wasm, js } = compileTargets(source, fileName)
  const minified = minifySync('step.mjs', js, { module: true })
  if (minified.errors.length) throw Error(fileName + ': ' + minified.errors[0].message)
  return { wasm, js: Buffer.from(minified.code) }
}
