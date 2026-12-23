import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { asset, compile, feature, game, requires } from '../spike/index.mjs'
import { loader } from '../spike/loader.mjs'
import { property } from './seeds.mjs'

property(
  'changing demand, time and missing rows affect only the requested loader boundary',
  async ({ int, pick }, trace) => {
    const keys = ['road', 'paint']
    const boundaries = ['nextHeat', 'nextFrame']
    const versions = []
    for (let edition = 0; edition < 3; edition++) {
      const rows = new Map()
      const declarations = []
      for (const [i, key] of keys.entries()) {
        if (edition === i + 1) continue
        const start = edition === 0 ? 0 : int(6)
        const end = start + 6 + int(6)
        const value = 10 * edition + i
        rows.set(key, { value, start, end })
        declarations.push(
          feature(key, { activate: boundaries[i], start, end }, asset('data', Uint8Array.of(value))),
        )
      }
      const { plan, blobs } = await compile(game(declarations))
      versions.push({ rows, plan, read: (hash) => blobs.get(hash) })
    }
    let current = versions[0]
    let now = 0
    const wanted = new Set()
    const veto = new Set()
    const installed = new Map()
    const live = (row) => row && row.start <= now && now < row.end
    const world = await loader(current, {
      auto: false,
      allowMissing: true,
      now: () => now,
      canActivate: (key) => !veto.has(key),
      prepare: ({ blobs }) => blobs.values().next().value[0],
    })
    async function run(command, arg) {
      trace(command + ' ' + (arg ?? '') + ' at ' + now)
      if (command === 'watch' || command === 'unwatch') {
        if (command === 'watch') wanted.add(arg)
        else wanted.delete(arg)
        await world[command](arg)
      } else if (command === 'veto') {
        if (veto.has(arg)) veto.delete(arg)
        else veto.add(arg)
      } else if (command === 'update') {
        current = versions[arg]
        await world.update(current)
      } else if (command === 'clock') {
        now = arg
        await world.sync()
      } else {
        const key = keys[boundaries.indexOf(command)]
        const target = current.rows.get(key)
        if (!wanted.has(key) || !live(target)) installed.delete(key)
        else if (!veto.has(key)) installed.set(key, target)
        else if (!live(installed.get(key))) installed.delete(key)
        world[command]()
      }
      for (const key of keys) assert.equal(world.get(key)?.value, installed.get(key)?.value, key)
    }
    try {
      // Disappearance from the release withdraws the current value while
      // preserving the demand. Its return needs no second watch.
      for (const key of keys) await run('watch', key)
      for (const boundary of boundaries) await run(boundary)
      const missing = int(2)
      await run('update', missing + 1)
      await run(boundaries[missing])
      await run('update', 0)
      await run(boundaries[missing])
      for (let i = 0; i < 40; i++) {
        const op = int(10)
        if (op < 3) await run(['watch', 'unwatch', 'veto'][op], pick(keys))
        else if (op < 5) await run('update', int(versions.length))
        else if (op < 7) await run('clock', int(15))
        else await run(pick(boundaries))
      }
      for (const key of keys) await run('unwatch', key)
      for (const boundary of boundaries) await run(boundary)
    } finally {
      await world.dispose()
    }
    assert.equal(world.stats().bytes, 0)
  },
)

property(
  'loader recovery respects independent frame and heat boundaries and host retirement fences',
  async ({ int, pick }, trace) => {
    const start = 10 + int(900)
    const end = start + 4 + int(200)
    const preload = 1 + int(8)
    let now = start - preload - 1,
      permit = true,
      failPaint = true
    const fault = pick(['fetch', 'decode'])
    const late = pick(['resolve', 'reject'])
    const slow = Promise.withResolvers(),
      fence = Promise.withResolvers()
    const retired = [],
      optional = [],
      diagnostics = []
    let stale,
      failReplacement = true
    async function release(id, until, companion = false) {
      const { plan, blobs } = await compile(
        game(
          feature('base', asset('shared', Uint8Array.of(0))),
          feature('road', { start, end: until }, requires('base'), asset('grid', Uint8Array.of(id))),
          companion
            ? feature('paint', { alongside: 'road', activate: 'nextFrame' }, asset('skin', Uint8Array.of(4)))
            : [],
        ),
      )
      return {
        plan,
        read(hash) {
          const bytes = blobs.get(hash)
          if (bytes[0] === 3 && failReplacement && fault === 'fetch') return Promise.reject(Error('fetch'))
          return bytes
        },
      }
    }
    const [a, b, c] = await Promise.all([release(1, end, true), release(2, end + 10), release(3, end + 20)])
    const world = await loader(a, {
      auto: false,
      preloadMs: preload,
      now: () => now,
      canActivate: () => permit,
      onError: (error, key) => optional.push([error.message, key]),
      onFailure: ({ stage, feature }) => diagnostics.push([stage, feature]),
      async prepare({ key, blobs, plan }, signal) {
        const descriptor = plan.groups.find((g) => g.id === key).assets[0]
        const value = blobs.get(descriptor.hash)[0]
        if (value === 4 && failPaint) throw Error('paint')
        if (value === 2) {
          stale = signal
          await slow.promise
        }
        if (value === 3 && failReplacement && fault === 'decode') throw Error('decode')
        return value
      },
      async retire({ value }) {
        retired.push(value)
        if (value === 1) await fence.promise
      },
    })
    try {
      trace('preload boundary ' + (start - preload) + ', release at ' + start)
      await world.watch('road')
      assert.equal(world.stats().bytes, 0)
      now++
      await world.sync()
      await world.settled()
      assert.deepEqual(optional, [['paint', 'paint']])
      assert.deepEqual(diagnostics.splice(0), [['decode', 'paint']])
      assert.equal(world.stats().bytes, 2)
      assert.deepEqual(world.nextHeat(), [])
      failPaint = false
      await world.sync()
      await world.settled()
      now = start
      world.nextHeat()
      const first = world.get('road')
      assert.equal(first?.value, 1)
      assert.equal(world.get('paint'), undefined)
      world.nextFrame()
      assert.equal(world.get('paint')?.value, 4)

      trace('supersede pending decode, then fail its replacement in ' + fault)
      const changing = world.update(b)
      await tick()
      assert.equal(stale?.aborted, false)
      await assert.rejects(world.update(c), new RegExp(fault))
      assert.equal(stale.aborted, true)
      assert.deepEqual(diagnostics.splice(0), [[fault, 'road']])
      world.nextHeat()
      assert.equal(world.get('road'), first)
      assert.equal(world.get('paint')?.value, 4)
      world.nextFrame()
      assert.equal(world.get('paint'), undefined)

      trace('retry C, then ' + late + ' cancelled B')
      failReplacement = false
      permit = false
      await world.sync()
      if (late === 'resolve') slow.resolve()
      else slow.reject(Error('late B'))
      await changing
      await tick()
      assert.deepEqual(diagnostics, [])
      assert.deepEqual(retired.sort(), late === 'resolve' ? [2, 4] : [4])
      assert.equal(world.stats().bytes, 3)
      now = end - 1
      world.nextHeat()
      assert.equal(world.get('road'), first)
      now = end
      world.nextHeat()
      assert.equal(world.get('road'), undefined)
      permit = true
      world.nextHeat()
      assert.equal(world.get('road')?.value, 3)
      await world.unwatch('road')
      world.nextFrame()
      assert.equal(world.get('road')?.value, 3)
      world.nextHeat()
      assert.equal(world.get('road'), undefined)
      await tick()
      trace('wait for release of old grid and shared storage')
      assert.equal(world.stats().bytes, 2)
      assert.equal(first.blobs.size, 2)
      fence.resolve()
      await world.dispose()
      assert.equal(first.blobs.size, 0)
      assert.equal(world.stats().bytes, 0)
      assert.deepEqual(retired.sort(), late === 'resolve' ? [1, 2, 3, 4] : [1, 3, 4])
    } finally {
      slow.resolve()
      fence.resolve()
      await world.dispose()
    }
  },
)
