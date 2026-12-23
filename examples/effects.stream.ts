'use stream'

import { defineStream, Effect, Requires, trait } from '@automata-pinata/stream'

const Offset = trait()
const Scale = trait()
const Mirror = trait()
const effects = defineStream({ offset: Offset, scale: Scale, mirror: Mirror })

// Requesting scale applies the offset first. Mirror stays unloaded.
export default function graph({ amount, double }: { amount: number; double: boolean }) {
  const offset = double
    ? Effect({
        parameter: amount,
        step: (value: number, _tick: number, delta: number): number => (value + Math.imul(delta, 2)) | 0,
      })
    : Effect({
        parameter: amount,
        step: (value: number, _tick: number, delta: number): number => (value + delta) | 0,
      })
  const scale = Effect({
    parameter: 2,
    step: (value: number, _tick: number, factor: number): number => Math.imul(value, factor),
  })
  const mirror = Effect({
    step: (value: number, _tick: number, origin: number): number => (origin - value) | 0,
  })
  return [
    effects.feature(Scale, Requires(Offset), scale),
    effects.feature(Offset, offset),
    effects.feature(Mirror, mirror),
  ]
}
