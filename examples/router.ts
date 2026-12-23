import assert from 'node:assert/strict'
import { stream } from '@automata-pinata/stream'

const pages = await stream({ prepare: async (title) => ({ title }) })

async function openChart(signal: AbortSignal) {
  const route = pages.view({ signal })
  if (!(await route.prepare('chart', 'Monthly totals')) || signal.aborted) return
  route.commit()
  return route.get('chart')
}

const first = new AbortController()
const second = new AbortController()
try {
  const pending = openChart(first.signal)
  first.abort() // The reader left before the page was ready.
  assert.equal(await pending, undefined)
  assert.equal((await openChart(second.signal))?.title, 'Monthly totals')
  console.log('Only the second visit opened the chart.')
} finally {
  second.abort()
  await pages.dispose()
}
