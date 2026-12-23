'use stream'

import { defineStream, required, trait } from '@automata-pinata/stream'

export const Panel = trait()
export const Chart = trait(required())
export const Highlight = trait({ color: '' })
export const Data = trait()
export const Damping = trait()
export const Scroll = trait()

export const dashboard = defineStream({
  chart: Chart,
  data: Data,
  damping: Damping,
  scroll: Scroll,
  panel: Panel,
  highlight: Highlight,
})
