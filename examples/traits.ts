import { DeferredUpdate, LiveUpdate, Needs, type World, type Release } from '@automata-pinata/stream'
import { Accent, Chart, dashboard, Panel } from './roles.ts'

export async function loadChart(world: World, release: Release) {
  const session = await dashboard.connect(world, release, {
    Chart: (assets) => ({ columns: assets.bytes('columns')[0] }),
    Accent: () => ({ color: 'teal' }),
  })
  const panel = world.spawn(Panel, Needs(Chart))
  try {
    await session.ready()
    await session.settled() // Include the optional accent in this sample.
    session.commit(DeferredUpdate) // Install the chart and its layout together.
    session.commit(LiveUpdate)
    return { columns: world.get(Chart)?.columns, color: world.get(panel, Accent)?.color }
  } finally {
    world.destroy(panel)
    await session.dispose()
  }
}
