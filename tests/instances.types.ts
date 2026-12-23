import { createInstances, required, trait, type World, type Placement } from '@automata-pinata/stream'

declare const world: World
const Track = trait({ x: required<number>() })
const group = createInstances(world)
const input: readonly Placement[] = [{ key: 'track', revision: 'v1', traits: [Track({ x: 7 }), trait()] }]
group.replace(input)
// @ts-expect-error Revisions cannot be omitted.
group.replace([{ key: 'track', traits: [Track({ x: 0 })] }])
// @ts-expect-error Required fields need explicit initialization.
group.replace([{ key: 'track', revision: 'v2', traits: [Track] }])
// @ts-expect-error Pure outputs are mapped to local Koota traits first.
group.replace([{ key: 'track', revision: 'v3', traits: [{ x: 2 }] }])
