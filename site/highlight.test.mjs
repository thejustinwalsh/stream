import assert from 'node:assert/strict'
import test from 'node:test'
import { highlightSnippets } from './highlight.mjs'

const block = (source) => `<pre><code data-lang="ts">${source}</code></pre>`
const unstyle = (html) => html.replace(/<span class="tok-[a-z]+">|<\/span>/g, '')

test('TypeScript calls, fields and keywords keep their meaning across comments and spaces', () => {
  const source = block(`const data = Asset({ id: 'hues', source: Uint8Array.of(30, 210) })

await session.ready()
world.query(Particle, Glow).each /* update */ ((p, g) =&gt; {
  g.hue = g.from + p.age // local hue
})`)
  const html = highlightSnippets(source)
  assert.equal(unstyle(html), source)
  for (const [name, value] of [
    ['keyword', 'await'],
    ['string', "'hues'"],
    ['function', 'of'],
    ['function', 'each'],
    ['type', 'Glow'],
    ['number', '210'],
    ['comment', '/* update */'],
    ['comment', '// local hue'],
    ['property', 'from'],
    ['property', 'id'],
    ['operator', '=&gt;'],
  ]) {
    assert.ok(html.includes(`<span class="tok-${name}">${value}</span>`), value)
  }
})

test('code stays escaped exactly once, including HTML in strings and literal entities', () => {
  const source = block(`if (x &lt; 3 &amp;&amp; x &gt;= 0) print('&lt;/code&gt;&lt;script&gt;&amp;lt;')`)
  const html = highlightSnippets(source)
  assert.equal(unstyle(html), source)
  assert.ok(!html.includes('<script>'))
  assert.ok(html.includes('<span class="tok-operator">&gt;=</span>'))
  assert.equal(highlightSnippets(html), html)
})

test('only marked blocks change, with tabs, nested braces and blank lines intact', () => {
  const inline = '<code>Needs(Glow)</code><pre><code>let x</code></pre>'
  const first = block('const read = (n: number) => n')
  const second = block('\n\tconst value = `🌟 ${read({ n: 1 })} &amp; ${x}!`\n\n')
  const html = highlightSnippets(first + inline + second)
  assert.equal(unstyle(html), first.replace('=>', '=&gt;') + inline + second)
  assert.ok(html.includes('<span class="tok-type">number</span>'))
  assert.ok(html.includes('<span class="tok-string">}!`</span>'))
})

test('interactive steps keep their selectors and highlight method calls', () => {
  const code = '<pre data-line="apply"><code data-lang="ts">session.commit(LiveUpdate)</code></pre>'
  const output = highlightSnippets(code)
  assert.ok(output.includes('<span class="tok-function">commit</span>'))
  assert.equal(unstyle(output), code)
})
