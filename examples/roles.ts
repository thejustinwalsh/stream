'use stream'

import { defineStream, required, trait } from '@automata-pinata/stream'

export const Panel = trait()
export const Chart = trait(required<{ columns: number }>())
export const Layout = trait()
export const Accent = trait({ color: '' })
export const dashboard = defineStream({ Chart, Layout, Panel, Accent })
