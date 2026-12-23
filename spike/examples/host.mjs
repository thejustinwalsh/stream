import { Needs } from '@automata-pinata/stream'
import { createWorld } from 'koota/isolated'
import { tick } from '../plan.mjs'
import { dashboard, Panel, Chart, Highlight } from './traits.mjs'

export async function chartHost(firstRelease, onError) {
  const world = createWorld()
  let content
  async function dispose() {
    try {
      await content?.dispose()
    } finally {
      world.destroy()
    }
  }

  try {
    content = await dashboard.connect(
      world,
      firstRelease,
      {
        chart: ({ json, plan }) => {
          const series = json('series')
          const axis = json('axis')
          if (!Number.isFinite(series.center) || series.center !== axis.center)
            throw Error('Series and axis have different centers')
          return { series, axis, speed: plan.speed }
        },
        highlight: ({ json }) => json('ink'),
      },
      { onError },
    )
    world.add(Needs(Chart))
    await content.ready()
  } catch (error) {
    await dispose()
    throw error
  }

  return {
    addPanel: () => world.spawn(Panel),
    color: (panel) => world.get(panel, Highlight)?.color,
    update: (release) => content.update(release),
    settled: () => content.settled(),
    nextFrame: () => content.nextFrame(),
    refresh() {
      content.nextHeat()
      if (!world.get(Chart)) throw Error('Missing chart data')
    },
    sample(speed = 1500) {
      const chart = world.get(Chart)
      return {
        series: chart.series.center,
        axis: chart.axis.center,
        speed: tick(speed, chart),
        highlights: world.query(Panel, Highlight).length,
      }
    },
    dispose,
  }
}
