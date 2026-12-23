'use stream'

import { Asset, Requires } from '@automata-pinata/stream'
import { dashboard, Chart, Data } from './traits.mjs'

export default [
  dashboard.feature(Chart, Requires(Data)),
  dashboard.feature(
    Data,
    Asset({ id: 'series', source: new URL('./basic-series.json', import.meta.url) }),
    Asset({ id: 'axis', source: new URL('./basic-axis.json', import.meta.url) }),
  ),
]
