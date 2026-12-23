import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorld } from 'koota/isolated'
import {
  Alongside,
  Asset,
  DeferredUpdate,
  Impulse,
  LiveUpdate,
  Needs,
  NextFrame,
  On,
  Surface,
  defineStream,
  trait,
} from '@automata-pinata/stream'
import { compileGraph } from '@automata-pinata/stream/compiler'
import { compile } from '../spike/index.mjs'

test('policy tags work in Koota and preserve implicit and legacy declarations', (t) => {
  const world = createWorld()
  t.after(() => world.destroy())
  const entity = world.spawn(LiveUpdate)
  assert.equal(NextFrame, LiveUpdate)
  assert.ok(world.has(entity, NextFrame))
  assert.equal(world.has(entity, DeferredUpdate), false)
  world.add(entity, DeferredUpdate)
  assert.ok(world.has(entity, DeferredUpdate))

  const { feature, Rules, Theme, Panel } = defineStream({ Rules: trait(), Theme: trait(), Panel: trait() })
  assert.deepEqual(feature(Rules, DeferredUpdate), feature(Rules))
  assert.deepEqual(feature(Theme, LiveUpdate), feature(Theme, NextFrame))
  for (const link of [On(Panel), Alongside(Rules)]) {
    assert.equal(feature(Theme, link).activate, 'nextFrame')
    assert.deepEqual(feature(Theme, link, LiveUpdate), feature(Theme, link))
    assert.throws(() => feature(Theme, DeferredUpdate, link), /require LiveUpdate/)
    assert.throws(() => feature(Theme, link, DeferredUpdate), /require LiveUpdate/)
  }
  for (const rule of [Impulse({ amount: 1 }), Surface({ keepPercent: 90 })])
    assert.throws(() => feature(Rules, rule, LiveUpdate), /require DeferredUpdate/)
  for (const first of [LiveUpdate, DeferredUpdate, NextFrame])
    for (const second of [LiveUpdate, DeferredUpdate, NextFrame])
      assert.throws(() => feature(Theme, first, second), /duplicate update policy/)
})

test('checked graphs preserve the plan, revision and simulation digest across policy names', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'stream-policy-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'store.stream.ts')
  async function graph(live, deferred) {
    await writeFile(
      source,
      `'use stream'
       import { trait, defineStream, LiveUpdate as Live, DeferredUpdate, NextFrame, On, Alongside }
         from '@automata-pinata/stream'
       const s = defineStream({ Rules: trait(), Theme: trait(), Panel: trait(), Accent: trait() })
       export default [
         s.feature(s.Rules${deferred}),
         s.feature(s.Theme, ${live}),
         s.feature(s.Accent, On(s.Panel), Alongside(s.Rules)),
       ]`,
    )
    return (await compileGraph(source)).plan
  }
  const old = await graph('NextFrame', '')
  const current = await graph('Live', ', DeferredUpdate')
  assert.deepEqual(current, old)
  assert.deepEqual(Object.fromEntries(current.groups.map((g) => [g.id, g.activate])), {
    Rules: 'nextHeat',
    Theme: 'nextFrame',
    Accent: 'nextFrame',
  })
  await assert.rejects(graph('Live, NextFrame', ''), /duplicate update policy/)
  await assert.rejects(graph('Live()', ''), /Dynamic calls/)
  await assert.rejects(graph('Live', ', DeferredUpdate, On(s.Panel)'), /require LiveUpdate/)
})

test('a commit publishes only the chosen policy and rejects unknown identities before any writes', async (t) => {
  const world = createWorld()
  const store = defineStream({ Theme: trait(), Rules: trait() })
  const { Theme, Rules, feature } = store
  const { plan } = await compile([feature(Theme, LiveUpdate), feature(Rules, DeferredUpdate)])
  const checked = []
  const session = await store.connect(
    world,
    { plan, read: assert.fail },
    {},
    {
      canActivate(type) {
        checked.push(type)
        return true
      },
    },
  )
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  world.add(Needs(Theme), Needs(Rules))
  await session.ready()
  assert.throws(() => session.commit(), TypeError)
  for (const invalid of [null, Theme, LiveUpdate(), 'LiveUpdate', 'nextHeat', { id: LiveUpdate.id }])
    assert.throws(() => session.commit(invalid), TypeError)
  assert.deepEqual(checked, [])
  assert.ok(!world.has(Theme) && !world.has(Rules))

  const live = session.commit(LiveUpdate)
  assert.deepEqual(checked, [Theme])
  assert.deepEqual(live.map((change) => change.key), ['Theme'])
  assert.ok(world.has(Theme) && !world.has(Rules))
  assert.deepEqual(session.nextFrame(), [])
  const deferred = session.nextHeat()
  assert.deepEqual(deferred.map((change) => change.key), ['Rules'])
  assert.ok(world.has(Rules))
  assert.deepEqual(session.commit(DeferredUpdate), [])

  world.remove(Needs(Theme), Needs(Rules))
  await session.ready()
  assert.deepEqual(session.commit(DeferredUpdate), [{ key: 'Rules', from: deferred[0].to, to: null }])
  assert.ok(world.has(Theme) && !world.has(Rules))
  assert.deepEqual(session.nextFrame(), [{ key: 'Theme', from: live[0].to, to: null }])
  assert.equal(world.has(Theme), false)
  assert.deepEqual(session.commit(NextFrame), [])
})

test('a headless host can change labels while a batch keeps its current rules', async (t) => {
  const world = createWorld()
  const store = defineStream({ Labels: trait({ version: 0 }), Rules: trait({ version: 0 }) })
  const { Labels, Rules, feature } = store
  async function release(version) {
    const file = Asset({ id: 'version', source: Uint8Array.of(version) })
    const { plan, blobs } = await compile([feature(Labels, LiveUpdate, file), feature(Rules, file)])
    return { plan, read: (hash) => blobs.get(hash) }
  }
  let busy = false
  const decode = (assets) => ({ version: assets.bytes('version')[0] })
  const session = await store.connect(
    world,
    await release(1),
    { Labels: decode, Rules: decode },
    { canActivate: (type) => type !== Rules || !busy },
  )
  t.after(async () => {
    await session.dispose()
    world.destroy()
  })
  const versions = () => [world.get(Labels)?.version, world.get(Rules)?.version]
  world.add(Needs(Labels), Needs(Rules))
  await session.ready()
  session.commit(DeferredUpdate)
  session.commit(LiveUpdate)
  assert.deepEqual(versions(), [1, 1])

  busy = true
  await session.update(await release(2))
  assert.deepEqual(versions(), [1, 1])
  session.commit(LiveUpdate)
  assert.deepEqual(session.commit(DeferredUpdate), [])
  assert.deepEqual(versions(), [2, 1])
  busy = false
  session.commit(DeferredUpdate)
  assert.deepEqual(versions(), [2, 2])
})
