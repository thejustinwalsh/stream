'use stream'

import { Alongside, Asset, Impulse, On, Requires, Surface } from '@automata-pinata/stream'
import { dashboard, Scroll, Damping, Panel, Chart, Data, Highlight } from './traits.mjs'

function retained(loss) {
  return Math.min(100, Math.max(0, 100 - loss))
}

export const data = dashboard.feature(
  Data,
  Asset({ id: 'series', source: new URL('./scrolling-series.json', import.meta.url) }),
  Asset({ id: 'axis', source: new URL('./scrolling-axis.json', import.meta.url) }),
)

// Apply both scroll settings together when the chart refreshes.
export const scroll = dashboard.feature(Scroll, Impulse({ amount: 75 }))
export const damping = dashboard.feature(Damping, Requires(Data), Surface({ keepPercent: retained(10) }))
export const chart = dashboard.feature(Chart, Requires(Damping), Requires(Scroll))
export const highlight = dashboard.feature(
  Highlight,
  Alongside(Chart),
  On(Panel),
  Asset({ id: 'ink', source: new URL('./highlight.json', import.meta.url) }),
)

export default [chart, data, scroll, damping, highlight]
