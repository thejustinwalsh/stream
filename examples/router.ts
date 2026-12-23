// A navigation lifetime belongs to the component, including its final unmount.
import assert from 'node:assert/strict'
import { stream } from '@automata-pinata/stream'

const panels = await stream({
  async prepare(revision) {
    return { title: revision === 'winter' ? 'Sleigh Garage' : 'Garage' }
  },
})

async function openGarage(revision: string, signal: AbortSignal) {
  const route = panels.view({ signal })
  try {
    if (!(await route.prepare('shop', revision)) || signal.aborted) return
    route.commit()
    if (route.revision('shop') === revision) return route.get('shop')
  } catch (error) {
    route.dispose()
    throw error
  }
  route.dispose()
}

const first = new AbortController()
const abandoned = openGarage('winter', first.signal)
first.abort()
const next = new AbortController()
assert.equal(await abandoned, undefined)
assert.equal((await openGarage('winter', next.signal))?.title, 'Sleigh Garage')
next.abort()
await panels.dispose()
console.log('Route prepared and committed with no animation loop')
