'use stream'

import { Alongside, Asset, On, Requires } from '@automata-pinata/stream'
import { Accent, Chart, dashboard, Layout, Panel } from './roles.ts'

export default [
  dashboard.feature(Chart, Requires(Layout)),
  dashboard.feature(Layout, Asset({ id: 'columns', source: Uint8Array.of(3) })),
  dashboard.feature(Accent, Alongside(Chart), On(Panel)),
]
