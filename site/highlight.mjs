import {
  createScanner,
  isKeywordKind,
  isKeywordTypeKind,
  isTriviaKind,
  SyntaxKind as K,
  tokenIsIdentifierOrKeyword,
} from 'typescript/unstable/ast'

function nextKind(scanner) {
  return scanner.lookAhead(() => {
    let kind = scanner.scan()
    while (isTriviaKind(kind)) kind = scanner.scan()
    return kind
  })
}

function tokenClass(scanner, previous) {
  const kind = scanner.getToken()
  if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) return 'comment'
  if (kind === K.NumericLiteral || kind === K.BigIntLiteral) return 'number'
  if (kind === K.StringLiteral || (kind >= K.FirstTemplateToken && kind <= K.LastTemplateToken)) {
    return 'string'
  }
  if (kind >= K.FirstBinaryOperator && kind <= K.LastBinaryOperator) return 'operator'
  if (!tokenIsIdentifierOrKeyword(kind)) return

  // A member such as g.from or Uint8Array.of can look like a keyword.
  const member = previous === K.DotToken || previous === K.QuestionDotToken
  const next = nextKind(scanner)
  if (next === K.OpenParenToken && (member || kind === K.Identifier)) return 'function'
  const key = next === K.ColonToken && (previous === K.OpenBraceToken || previous === K.CommaToken)
  if (member || key) return 'property'
  if (isKeywordTypeKind(kind) || /^[A-Z]/.test(scanner.getTokenText())) return 'type'
  if (isKeywordKind(kind)) return 'keyword'
}

function highlight(encoded) {
  // Decode the three entities used by the article once, before scanning.
  const text = encoded.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  const scanner = createScanner(false, undefined, text)
  const braces = []
  let previous
  let html = ''
  while (scanner.scan() !== K.EndOfFile) {
    if (scanner.getToken() === K.GreaterThanToken) scanner.reScanGreaterToken()
    // A closing brace can resume a template or close an object inside it.
    if (scanner.getToken() === K.CloseBraceToken && braces.pop() === K.TemplateHead) {
      scanner.reScanTemplateToken(false)
    }
    const kind = scanner.getToken()
    if (kind === K.TemplateHead || kind === K.TemplateMiddle) braces.push(K.TemplateHead)
    if (kind === K.OpenBraceToken) braces.push(kind)
    const name = tokenClass(scanner, previous)
    const raw = scanner.getTokenText()
    const value = raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    html += name ? `<span class="tok-${name}">${value}</span>` : value
    if (!isTriviaKind(kind)) previous = kind
  }
  return html
}

export function highlightSnippets(html) {
  return html.replace(/(?<=<code data-lang="ts">)[^<]*(?=<\/code><\/pre>)/g, highlight)
}
