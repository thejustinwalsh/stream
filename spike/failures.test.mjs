import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { defineStream, Needs, openRelease, required, trait } from '@automata-pinata/stream'
import { createWorld } from 'koota/isolated'
import { asset, compile, digest, feature, game } from './index.mjs'
import { loader } from './loader.mjs'
import { reportFailure } from '../dist/failures.js'

const root = 'https://private.invalid/test/?ticket=private'
const bytes = Uint8Array.of(1, 2, 3)
const hash = digest(bytes)
const road = feature('road', asset('deck', bytes))
const { plan, blobs } = await compile(game(road, feature('other')))
const revision = plan.revision
const source = { plan, read: (key) => blobs.get(key) }
const requiredRoad = { feature: 'road', revision, optional: false }
const head = { schema: 1, revision, hash: digest(JSON.stringify(plan)) }
const secret = new Error('private url or token')

test('diagnostics preserve plan IDs while omitting paths, URLs and unbounded strings', () => {
  const events = []
  const kept = [
    'Car',
    'Race',
    '1Grand.Prix_A',
    'route.halo',
    'prix.points',
    'cell.2-a',
    'ID..2',
    'A'.repeat(128),
  ]
  for (const feature of [
    ...kept,
    'https://invalid',
    '../private',
    'C:\\private',
    'a?access=1',
    'a=private',
    'p'.repeat(129),
  ])
    reportFailure((event) => events.push(event), secret, { stage: 'fetch', code: 'network', feature })
  assert.deepEqual(
    events.flatMap((event) => event.feature ?? []),
    kept,
  )
  assert.doesNotMatch(JSON.stringify(events), /private/)
})

test('http diagnostics distinguish invalid metadata, network, timeout and digest failures without raw values', async (t) => {
  const failures = []
  const options = { onFailure: (event) => failures.push(event) }
  const responses = [
    new Response('secret', { status: 403 }),
    Response.json({ ticket: 'private' }),
    secret,
    new DOMException('cancelled', 'AbortError'),
    new DOMException('timed out', 'TimeoutError'),
    Response.json(head),
    Response.json({}),
  ]
  t.mock.method(globalThis, 'fetch', async () => {
    const value = responses.shift()
    if (value instanceof Response) return value
    throw value
  })
  for (let i = 0; i < 6; i++) await assert.rejects(openRelease(root, options))
  assert.deepEqual(failures, [
    { stage: 'head', code: 'http', status: 403 },
    { stage: 'head', code: 'invalid' },
    { stage: 'head', code: 'network' },
    { stage: 'head', code: 'timeout' },
    { stage: 'plan', code: 'integrity', revision },
  ])
  assert.ok(failures.every(Object.isFrozen))
})

test('HTTP object delivery reports once per attempt with the complete release and asset identity', async (t) => {
  const failures = []
  const options = { onFailure: (event) => failures.push(event) }
  const responses = [
    Response.json(head),
    Response.json(plan),
    new Response(null, { status: 404 }),
    new Response(bytes.slice(1)),
    new Response(Uint8Array.of(2, 1, 3)),
    new Response(bytes),
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const content = await loader(await openRelease(root, options), options)
  t.after(() => content.dispose())
  await assert.rejects(content.watch('road'), /404/)
  await assert.rejects(content.sync(), /Truncated/)
  await assert.rejects(content.sync(), /verification/)
  await content.sync()
  content.nextHeat()
  assert.ok(content.get('road'))
  assert.deepEqual(failures, [
    { ...requiredRoad, asset: hash, stage: 'fetch', code: 'http', status: 404 },
    { ...requiredRoad, asset: hash, stage: 'verify', code: 'integrity' },
    { ...requiredRoad, asset: hash, stage: 'verify', code: 'integrity' },
  ])
})

test('one failed fetch shared by two roots reports only once, even when the reporter throws', async (t) => {
  const { plan } = await compile(game(road, feature('alias', asset('mesh', bytes))))
  const failures = []
  let reads = 0
  const content = await loader(
    {
      plan,
      read() {
        reads++
        throw secret
      },
    },
    {
      onFailure(event) {
        failures.push(event)
        throw Error('Reporter offline')
      },
    },
  )
  t.after(() => content.dispose())
  await assert.rejects(content.watch('road', 'alias'), (error) => error === secret)
  await content.settled()
  assert.equal(reads, 1)
  assert.deepEqual(failures, [
    { ...requiredRoad, revision: plan.revision, asset: hash, stage: 'fetch', code: 'network' },
  ])
})

test('invalid replacements and byte budget rejections are reported before I/O', async (t) => {
  const failures = []
  const content = await loader(
    { plan, read: assert.fail },
    {
      maxBytes: 1,
      onFailure: (event) => failures.push(event),
    },
  )
  t.after(() => content.dispose())
  assert.throws(() => content.update({ plan: { revision: 'secret' } }), /Invalid Stream source/)
  await assert.rejects(content.watch('road'), /budget/)
  const moved = await compile(game(feature('road', { activate: 'nextFrame' })))
  assert.throws(() => content.update({ plan: moved.plan, read: assert.fail }), /boundary changed/)
  assert.deepEqual(failures, [
    { stage: 'plan', code: 'invalid' },
    { ...requiredRoad, stage: 'fetch', code: 'budget' },
    { stage: 'plan', code: 'invalid', revision: moved.plan.revision },
  ])
})

test('runtime publication reports a PascalCase Koota key once without the original error', async (t) => {
  const key = 'Race'
  const { plan } = await compile(game(feature(key)))
  const Race = trait()
  const events = defineStream({ [key]: Race })
  const world = createWorld()
  const failures = []
  const content = await events.connect(
    world,
    { plan, read: assert.fail },
    {},
    {
      onFailure: (event) => failures.push(event),
    },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(Race))
  await content.ready()
  t.mock.method(world, 'upsert', () => {
    throw secret
  })
  assert.throws(
    () => content.nextHeat(),
    (error) => error === secret,
  )
  assert.deepEqual(failures, [
    { stage: 'runtime', code: 'exception', revision: plan.revision, optional: false, feature: key },
  ])
})

test('an optional failed decode leaves the starting grid ready and retains onError semantics', async (t) => {
  const promo = feature('promo', { alongside: 'road', activate: 'nextFrame' })
  const { plan } = await compile(game(road, promo))
  const Road = trait(required())
  const Promo = trait(required())
  const events = defineStream({ road: Road, promo: Promo })
  const failures = []
  const errors = []
  const world = createWorld()
  const content = await events.connect(
    world,
    { ...source, plan },
    {
      road: () => 'ready',
      promo() {
        throw secret
      },
    },
    {
      onError(error, key) {
        errors.push([error, key])
        throw Error('Optional reporter offline')
      },
      async onFailure(event) {
        failures.push(event)
        throw Error('reporting offline')
      },
    },
  )
  t.after(async () => {
    await content.dispose()
    world.destroy()
  })
  world.add(Needs(Road))
  await content.ready()
  await content.settled()
  content.nextFrame()
  content.nextHeat()
  assert.equal(world.get(Road), 'ready')
  assert.equal(world.get(Promo), undefined)
  assert.deepEqual(errors, [[secret, 'promo']])
  assert.deepEqual(failures, [
    { stage: 'decode', code: 'exception', feature: 'promo', optional: true, revision: plan.revision },
  ])
})

test('retirement and activation preserve host errors while normal vetoes are silent', async () => {
  const failures = []
  let attempt = 0
  const content = await loader(source, {
    canActivate() {
      if (++attempt === 2) throw secret
      return attempt > 2
    },
    retire() {
      throw secret
    },
    onFailure: (event) => failures.push(event),
  })
  await content.watch('road')
  assert.deepEqual(content.nextHeat(), [])
  assert.throws(
    () => content.nextHeat(),
    (e) => e === secret,
  )
  content.nextHeat()
  assert.ok(content.get('road'))
  await assert.rejects(content.dispose(), (error) => error.errors[0] === secret)
  assert.equal(content.stats().bytes, 0)
  assert.deepEqual(failures, [
    { ...requiredRoad, stage: 'activate', code: 'exception' },
    { ...requiredRoad, stage: 'retire', code: 'exception' },
  ])
})

test('a superseded object or decoder that rejects late is silent', async () => {
  for (const phase of ['read', 'prepare']) {
    const failures = []
    const started = Promise.withResolvers()
    const late = Promise.withResolvers()
    const wait = () => {
      started.resolve()
      return late.promise
    }
    const content = await loader(
      { plan, read: phase === 'read' ? wait : source.read },
      {
        prepare: phase === 'prepare' ? wait : undefined,
        onFailure: (event) => failures.push(event),
      },
    )
    const pending = content.watch('road')
    await started.promise
    await content.unwatch('road')
    late.reject(secret)
    await pending
    await turn()
    await content.dispose()
    assert.deepEqual(failures, [])
  }
})

for (const asyncFailure of [false, true]) {
  test(
    'Koota preserves load failures when an error observer ' + (asyncFailure ? 'rejects' : 'throws'),
    async (t) => {
      const Road = trait(required())
      const events = defineStream({ road: Road })
      const world = createWorld()
      const errors = []
      const content = await events.connect(
        world,
        source,
        {
          road() {
            throw secret
          },
        },
        {
          onError(error, key) {
            errors.push([error, key])
            const down = Error('Reporter unavailable')
            if (asyncFailure) return Promise.reject(down)
            throw down
          },
        },
      )
      t.after(async () => {
        await content.dispose()
        world.destroy()
      })
      world.add(Needs(Road))
      await assert.rejects(content.ready(), (e) => e === secret)
      await turn()
      assert.deepEqual(errors, [[secret, 'road']])
      assert.equal(world.has(Road), false)
    },
  )
}
