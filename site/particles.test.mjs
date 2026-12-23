import assert from 'node:assert/strict'
import test from 'node:test'
import { compileParticles } from './compile-particles.mjs'
import { createParticles } from './particles.mjs'

const release = await compileParticles()

async function open(t, options) {
  const demo = await createParticles(release, options)
  t.after(() => demo.dispose())
  return demo
}

test('the example palette reaches both existing and newly spawned particles', async (t) => {
  const demo = await open(t)
  const ages = Array.from({ length: 12 }, (_, i) => i / 11)
  assert.deepEqual(demo.state(), {
    particles: ages.map((age) => ({ age, hue: null })),
    emitters: 0,
    glowing: 0,
  })

  demo.spawn(0.75)
  const installing = demo.addEmitter()
  assert.equal(demo.state().glowing, 0)
  await installing
  assert.equal(demo.state().glowing, 13)
  demo.spawn(0.25)
  const lit = demo.state()
  assert.equal(lit.glowing, 14)
  assert.equal(lit.emitters, 1)
  assert.deepEqual(lit.particles.slice(-2), [
    { age: 0.75, hue: 165 },
    { age: 0.25, hue: 75 },
  ])
  assert.deepEqual(
    lit.particles.slice(0, 12),
    ages.map((age) => ({ age, hue: 30 + 180 * age })),
  )
})

test('only the last emitter withdraws Glow, leaving every particle available for reuse', async (t) => {
  const demo = await open(t)
  await demo.addEmitter()
  await demo.addEmitter()
  await demo.addEmitter()
  assert.equal(demo.state().emitters, 2)
  demo.spawn()
  const lit = demo.state()
  assert.equal(lit.glowing, 13)

  await demo.removeEmitter()
  assert.deepEqual(demo.state(), { ...lit, emitters: 1 })
  await demo.removeEmitter()
  await demo.removeEmitter()
  assert.deepEqual(demo.state(), {
    particles: lit.particles.map(({ age }) => ({ age, hue: null })),
    emitters: 0,
    glowing: 0,
  })
  await demo.addEmitter()
  assert.deepEqual(demo.state(), { ...lit, emitters: 1 })
})

test('two worlds share the graph but count their own demand', async (t) => {
  const left = await open(t)
  const right = await open(t)
  await left.addEmitter()
  assert.equal(left.state().glowing, 12)
  assert.equal(right.state().glowing, 0)
  await right.addEmitter()
  await left.removeEmitter()
  assert.equal(left.state().glowing, 0)
  assert.equal(right.state().glowing, 12)
})

test('a held read, a ready palette and a published Glow are distinct steps', async (t) => {
  const lab = await open(t, { manual: true })
  const particles = Array.from({ length: 12 }, (_, i) => ({ age: i / 11, hue: null }))
  const idle = { particles, emitters: 0, glowing: 0, reads: 0, bytes: null, phase: 'idle' }
  assert.deepEqual(lab.state(), idle)
  assert.deepEqual(lab.commit(), [])

  await lab.request()
  const reading = { ...idle, emitters: 1, reads: 1, phase: 'reading' }
  assert.deepEqual(lab.state(), reading)
  assert.deepEqual(lab.commit(), [])
  assert.deepEqual(lab.state(), reading)

  lab.spawn(0.25)
  await lab.deliver()
  const ready = {
    ...reading,
    particles: [...particles, { age: 0.25, hue: null }],
    bytes: [30, 210],
    phase: 'ready',
  }
  assert.deepEqual(lab.state(), ready)
  lab.spawn(0.75)
  assert.deepEqual(lab.state().particles.at(-1), { age: 0.75, hue: null })

  assert.deepEqual(lab.commit(), [{ key: 'Glow', from: null, to: release.plan.revision }])
  const active = {
    ...ready,
    particles: [...ready.particles, { age: 0.75 }].map(({ age }) => ({ age, hue: 30 + 180 * age })),
    glowing: 14,
    phase: 'active',
  }
  assert.deepEqual(lab.state(), active)
  assert.deepEqual(lab.commit(), [])
  assert.deepEqual(lab.state(), active)
})

test('Glow still applies to new particles until the commit that removes it', async (t) => {
  const lab = await open(t, { manual: true })
  await lab.request()
  await lab.deliver()
  lab.commit()
  lab.spawn(0.5)
  const active = lab.state()
  assert.deepEqual(active.particles.at(-1), { age: 0.5, hue: 120 })

  await lab.drop()
  assert.deepEqual(lab.state(), { ...active, emitters: 0, phase: 'withdrawing' })
  lab.spawn(0.25)
  const last = lab.state()
  assert.equal(last.glowing, 14)
  assert.deepEqual(last.particles.at(-1), { age: 0.25, hue: 75 })

  assert.deepEqual(lab.commit(), [{ key: 'Glow', from: release.plan.revision, to: null }])
  assert.deepEqual(lab.state(), {
    particles: last.particles.map(({ age }) => ({ age, hue: null })),
    emitters: 0,
    glowing: 0,
    reads: 1,
    bytes: null,
    phase: 'idle',
  })
  assert.deepEqual(lab.commit(), [])

  // A request in the same turn can reuse the retiring palette.
  await lab.request()
  assert.equal(lab.state().phase, 'ready')
  assert.equal(lab.state().reads, 1)
  lab.commit()
  assert.deepEqual(lab.state().particles, last.particles)
})

test('dropping a held request cancels it and a retry counts another read', async (t) => {
  const lab = await open(t, { manual: true })
  const idle = lab.state()
  await lab.request()
  await lab.drop()
  assert.deepEqual(lab.commit(), [])
  assert.deepEqual(lab.state(), { ...idle, reads: 1 })
  await lab.request()
  assert.equal(lab.state().reads, 2)
  assert.equal(lab.state().phase, 'reading')
  await lab.deliver()
  await lab.drop()
  assert.deepEqual(lab.commit(), [])
  assert.deepEqual(lab.state(), { ...idle, reads: 2 })
})

test('disposing a lab releases a held read without a delivery', { timeout: 2000 }, async () => {
  const lab = await createParticles(release, { manual: true })
  await lab.request()
  assert.equal(lab.state().phase, 'reading')
  await lab.dispose()
})
