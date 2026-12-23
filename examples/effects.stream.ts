'use stream'

import { defineStream, Effect, Requires, trait } from '@automata-pinata/stream'

const Boost = trait()
const Scale = trait()
const Unused = trait()
const effects = defineStream({ boost: Boost, scale: Scale, unused: Unused })

// Requesting scale also loads boost. The independent effect can stay unloaded.
export default function graph({ amount, charged }: { amount: number; charged: boolean }) {
  const boost = charged
    ? Effect({
        parameter: amount,
        step: (value: number, _tick: number, bonus: number): number => (value + Math.imul(bonus, 2)) | 0,
      })
    : Effect({
        parameter: amount,
        step: (value: number, _tick: number, bonus: number): number => (value + bonus) | 0,
      })
  const scale = Effect({
    parameter: 2,
    step: (value: number, _tick: number, factor: number): number => Math.imul(value, factor),
  })
  const unused = Effect({
    step: (value: number, _tick: number, origin: number): number => (origin - value) | 0,
  })
  return [
    effects.feature(Scale, Requires(Boost), scale),
    effects.feature(Boost, boost),
    effects.feature(Unused, unused),
  ]
}
