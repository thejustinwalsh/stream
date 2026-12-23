import { createTraitLibrary, f32, trait, traitDefinition, type World } from '@automata-pinata/stream'

declare const world: World
const library = createTraitLibrary()
const { Pilot, Position } = library.resolve([
  { id: 'Pilot', schema: {} },
  { id: 'Position', schema: { x: { type: 'f32', value: 0 }, name: '', rank: 1, active: true } },
])
const pilot = world.spawn(Pilot, Position({ x: 27, name: 'pilot', rank: 10, active: false }))
const speed: number | undefined = world.get(pilot, Position)?.x
void speed
const Awake = trait({ awake: true })
const bound: typeof Awake = library.bind({ Awake }).Awake
void bound
const Lamp = trait({ x: f32(0), lit: false })
const resolved = library.resolve([traitDefinition('Lamp', Lamp)])
const typedLamp: typeof Lamp = resolved.Lamp
void typedLamp
// @ts-expect-error Host definitions preserve the original trait shape.
resolved.Lamp({ lit: 'yes' })
// @ts-expect-error The numeric descriptor keeps a numeric field.
Position({ x: 'slow' })
// @ts-expect-error Binding a string in place of a Koota trait is invalid.
library.bind({ Pilot: 'Pilot' })
// @ts-expect-error Runtime initializers are never wire defaults.
library.resolve([{ id: 'A', schema: { value: () => 1 } }])
// @ts-expect-error The returned binding record only contains declared traits.
void library.resolve([{ id: 'Pilot', schema: {} }]).Pilto
