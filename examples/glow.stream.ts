'use stream'

import { trait } from 'koota'
import { Asset, defineStream, LiveUpdate, On, Requires } from '@automata-pinata/stream'

export const Particle = trait({ age: 0 }) // 0 at birth, 1 at the end of its life
export const Glow = trait({ from: 0, to: 0, hue: 0 })
const Palette = trait()
export const sparks = defineStream({ Particle, Glow, Palette })

export default [
  sparks.feature(Glow, Requires(Palette), On(Particle)),
  sparks.feature(Palette, LiveUpdate, Asset({ id: 'hues', source: Uint8Array.of(30, 210) })),
]
