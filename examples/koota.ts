import assert from 'node:assert/strict'
import { createWorld, stream, trait } from '@automata-pinata/stream'

const Editing = trait()
const world = createWorld()
const chart = world.spawn()

const colors = await stream({ prepare: (color) => ({ color }) })
const theme = colors.view({ canSwap: () => !world.has(chart, Editing) })

try {
  await theme.prepare('accent', 'teal')
  theme.commit()

  world.add(chart, Editing)
  await theme.prepare('accent', 'coral')
  assert.deepEqual(theme.commit(), [])
  assert.equal(theme.get('accent')?.color, 'teal')

  // The prepared color is still available when editing ends.
  world.remove(chart, Editing)
  theme.commit()
  assert.equal(theme.get('accent')?.color, 'coral')
  console.log('Chart accent stayed teal while editing, then changed to coral.')
} finally {
  await colors.dispose()
  world.destroy()
}
