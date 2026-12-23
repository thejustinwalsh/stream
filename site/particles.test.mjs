import assert from 'node:assert/strict'
import test from 'node:test'
import { compileParticles } from './compile-particles.mjs'
import { createParticles } from './particles.mjs'

const release = await compileParticles()

async function open(t) {
  const demo = await createParticles(release)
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
