import { inspectFunctions } from './spike/pure-functions.mjs'
import { inspectGraph } from './spike/purity.mjs'

const graphFile = /\.stream\.[cm]?[jt]sx?$/

function hasDirective(program) {
  for (const statement of program.body) {
    if (statement.directive == null) break
    if (statement.directive === 'use stream') return true
  }
  return false
}

const pureGraph = {
  meta: { type: 'problem', schema: [] },
  createOnce(context) {
    return {
      before() {
        return graphFile.test(context.filename) || context.sourceCode.text.includes('use stream')
      },
      Program(program) {
        const file = context.filename

        try {
          // Use the editor's current buffer. Imported declarations are checked from disk.
          if (inspectFunctions(file, context.sourceCode.text)) return
          if (!graphFile.test(file) && !hasDirective(program)) return
          inspectGraph(file, context.sourceCode.text)
        } catch (error) {
          if (error.file === file && error.line && error.column) {
            const start = { line: error.line, column: error.column - 1 }
            const code = context.sourceCode
            const token = code.getTokenByRangeStart(code.getIndexFromLoc(start))
            context.report({ loc: token?.loc ?? start, message: error.reason ?? error.message })
          } else {
            // Oxlint can only highlight a range in this file. Keep the actual
            // dependency path and line in the diagnostic for transitive failures.
            context.report({ loc: { line: 1, column: 0 }, message: error.message })
          }
        }
      },
    }
  },
}

export default { meta: { name: 'stream' }, rules: { 'pure-graph': pureGraph } }
