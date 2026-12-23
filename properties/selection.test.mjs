import assert from 'node:assert/strict'
import { setImmediate as drain } from 'node:timers/promises'
import {
  buildTree,
  connectTree,
  createTree,
  defer,
  readView,
  required,
  trait,
  view,
} from '@automata-pinata/stream'
import { property } from './seeds.mjs'

const Track = trait(required())
const cancelled = { name: 'AbortError' }
const byte = (n) => Uint8Array.of(n)

// Build a DAG from earlier rows, sometimes nesting the next row under its
// predecessor. Each node owns a unique byte and aliases one of four others.
function courses({ int, pick }) {
  const rows = new Map()
  let serial = 0
  function add(id, requires = [], parent) {
    rows.set(id, { id, requires, parent, body: ++serial, paint: 200 + int(4) })
  }
  const names = Array.from({ length: 6 + int(10) }, (_, i) => 'p' + i)
  for (const [i, id] of names.entries()) {
    const parent = int(3) ? undefined : names[i - 1]
    const requires = names.slice(0, i).filter((key) => key !== parent && !int(4))
    add(id, requires, parent)
  }
  add('host.input')
  add('host', ['host.input', pick(names)])
  add('layout', [pick(names)])
  add('track', [names.at(-1)], 'layout')
  add('poster.input')
  add('poster', ['poster.input'])
  add('unrelated')
  const extra = pick(names)
  const track = int(2) ? Track : 'track'
  const levels = [view({ track, other: extra })]
  const depth = int(4)
  for (let i = 0; i < depth; i++) levels.push(view({ child: levels.at(-1) }))
  const selection = view({
    child: levels.at(-1),
    alias: defer(track),
    poster: defer('poster'),
    absent: defer('absent'),
  })
  function change(id) {
    const row = rows.get(id)
    row.body = ++serial
    return row.body
  }
  return { rows, extra, levels, selection, change }
}

// Independent oracle. Walk from roots to parents and requirements recursively,
// using the author's input bytes. Delivery failure prunes results up the path
// but should never prevent requests for other reached assets.
function predict({ rows, extra }, missing) {
  const values = new Map()
  const assets = new Set()
  const active = new Set()
  function visit(id) {
    if (values.has(id)) return values.get(id)
    const row = rows.get(id)
    const deps = row.parent ? [row.parent, ...row.requires] : row.requires
    const children = deps.map(visit)
    assets.add(row.body)
    assets.add(row.paint)
    let result
    if (row.body !== missing && children.every(Boolean)) {
      result = { id, sum: children.reduce((sum, child) => sum + child.sum, row.body + row.paint) }
      active.add(id)
    }
    values.set(id, result)
    return result
  }
  const host = visit('host')
  const track = visit('track')
  const other = visit(extra)
  const poster = visit('poster')
  const retained = new Set([...active].flatMap((id) => [rows.get(id).body, rows.get(id).paint]))
  return { active, assets, retained, track, other, poster, acceptable: !!(host && track && other) }
}

function checkView({ levels }, snapshot, { track, other, poster }) {
  assert.ok(Object.isFrozen(snapshot))
  assert.deepEqual(Object.keys(snapshot).sort(), ['absent', 'alias', 'child', 'poster'])
  assert.deepEqual(snapshot.absent, { status: 'unavailable' })
  assert.deepEqual(snapshot.alias, { status: 'ready', data: track })
  assert.deepEqual(snapshot.poster, poster ? { status: 'ready', data: poster } : { status: 'unavailable' })
  let nested = snapshot
  for (const level of levels.toReversed()) {
    assert.deepEqual(Object.keys(nested.child), [])
    assert.throws(() => readView(view({}), nested.child), /reference/)
    nested = readView(level, nested.child)
    assert.ok(Object.isFrozen(nested))
  }
  assert.deepEqual(nested, { track, other })
}

async function fixture(random, run) {
  const model = courses(random)
  const tree = createTree()
  const reads = []
  const controls = { allow: true }
  let storage
  function release() {
    const specs = Array.from(model.rows.values(), ({ id, requires, parent, body, paint }) => ({
      id,
      parent,
      requires,
      variants: [
        {
          capability: 'road',
          data: null,
          assets: [
            { id: 'body', bytes: byte(body) },
            { id: 'paint', bytes: byte(paint) },
          ],
        },
      ],
    }))
    storage = buildTree(tree, specs).objects
  }
  let graph
  try {
    release()
    graph = await connectTree(tree, {
      roots: ['host'],
      traits: { track: Track },
      now: () => 100,
      concurrency: 2 + random.int(5),
      canActivate: () => controls.allow,
      async read(hash, { signal }) {
        const bytes = storage.get(hash)
        const value = bytes[0]
        reads.push(value)
        if (value === controls.missing) throw Error('Offline asset')
        if (value === controls.block) {
          controls.entered.resolve(signal)
          await controls.resume.promise
        }
        return bytes
      },
      operations: {
        road({ id, dependencies, assets }) {
          let sum = assets.get('body')[0] + assets.get('paint')[0]
          for (const value of dependencies.values()) sum += value.sum
          return { id, sum }
        },
      },
    })
    await run({ graph, model, release, reads, controls })
  } finally {
    controls.resume?.resolve()
    await graph?.dispose()
    tree.dispose()
  }
  assert.deepEqual(graph.stats(), { bytes: 0, objects: 0, running: 0, queued: 0 })
}

function checkReads(reads, expected, cached = new Set()) {
  const wanted = [...expected.assets].filter((value) => !cached.has(value))
  assert.deepEqual(reads.splice(0).sort(), wanted.sort(), 'exactly one read per new reached digest')
}

property(
  'nested views request the full invisible closure and replace only admitted snapshots',
  async (random, trace) => {
    await fixture(random, async ({ graph, model, reads, controls, release }) => {
      const { rows, selection, change } = model
      trace('cold nested selection')
      controls.missing = rows.get(random.pick(['poster', 'poster.input', 'none']))?.body
      const first = predict(model, controls.missing)
      const source = graph.request(selection)
      assert.equal(graph.request(selection), source)
      const live = await source
      const before = live.read()
      checkReads(reads, first)
      checkView(model, before, first)
      assert.deepEqual(new Set(graph.active()), first.active)
      const updates = []
      live.subscribe(() => updates.push(graph.peek(selection).live?.read()))

      const failed = random.pick(['host.input', 'layout', 'track', 'host', model.extra])
      trace('withdraw required asset ' + failed)
      controls.missing = change(failed)
      release()
      const denied = predict(model, controls.missing)
      assert.ok(await graph.prepare(selection))
      checkReads(reads, denied, first.retained)
      assert.deepEqual(new Set(graph.staged().active.map((node) => node.id)), denied.active)
      assert.equal(graph.commit(), denied.acceptable)
      graph.discard()
      await drain()
      assert.equal(live.read(), before)
      assert.deepEqual(new Set(graph.active()), first.active)
      assert.deepEqual(updates, [])

      trace('repair and replace a hidden input, then veto and retry')
      controls.missing = change(random.pick(['poster', 'poster.input']))
      if (!first.poster) controls.missing = undefined
      change('layout')
      release()
      const next = predict(model, controls.missing)
      assert.ok(await graph.prepare(selection))
      checkReads(reads, next, first.retained)
      controls.allow = false
      assert.equal(graph.commit(), false)
      assert.equal(live.read(), before)
      assert.deepEqual(updates, [])
      controls.allow = true
      assert.equal(graph.commit(), next.acceptable)
      assert.equal(graph.request(selection), source)
      assert.deepEqual(new Set(graph.active()), next.active)
      const after = live.read()
      checkView(model, after, next)
      checkView(model, before, first)
      assert.deepEqual(updates, [after])

      trace('unchanged preparation')
      assert.ok(await graph.prepare(selection))
      assert.ok(graph.commit())
      assert.equal(live.read(), after)
      assert.equal(updates.length, 1)
    })
  },
)

property('supersession and stale proposals cannot install a late selection', async (random, trace) => {
  await fixture(random, async ({ graph, model, controls, release }) => {
    const { selection, rows, change } = model
    const initial = view({ lonely: 'unrelated' })
    const live = await graph.request(initial)
    const before = live.read()
    const target = random.pick([...predict(model).active].filter((id) => !graph.active().includes(id)))
    trace('pause asset ' + target)
    controls.block = rows.get(target).body
    controls.entered = Promise.withResolvers()
    controls.resume = Promise.withResolvers()
    const staging = graph.prepare(selection)
    const reader = graph.request(selection)
    const signal = await controls.entered.promise
    assert.equal(graph.peek(selection).status, 'pending')
    assert.equal(live.read(), before)
    const discard = random.int(2)
    trace(discard ? 'discard stalled load' : 'supersede stalled load')
    if (discard) graph.discard()
    const restore = graph.prepare(initial)
    await assert.rejects(reader, cancelled)
    assert.equal(await staging, false)
    assert.ok(await restore)
    assert.ok(signal.aborted)
    assert.ok(graph.commit())
    controls.resume.resolve()
    await drain()
    assert.equal(graph.peek(selection).status, 'idle')
    assert.equal(live.read(), before)

    trace('reject a staged view after a version change')
    controls.block = undefined
    assert.ok(await graph.prepare(selection))
    const stale = graph.request(selection)
    change(target)
    release()
    assert.equal(graph.staged(), undefined)
    assert.equal(graph.commit(), false)
    graph.discard()
    await assert.rejects(stale, cancelled)
    assert.equal(live.read(), before)

    trace('retry and transfer ownership at commit')
    assert.ok(await graph.prepare(selection))
    const next = graph.request(selection)
    assert.notEqual(next, stale)
    assert.equal(graph.peek(selection).status, 'pending')
    assert.equal(live.read(), before)
    assert.ok(graph.commit())
    assert.throws(live.read, cancelled)
    checkView(model, (await next).read(), predict(model))
  })
})
