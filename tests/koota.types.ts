// Compile-only tests for the native Koota API.
import {
  defineStream,
  Needs,
  openRelease,
  required,
  Requires,
  trait,
  type FailureReporter,
  type Release,
  type StreamFailure,
  type World,
} from '@automata-pinata/stream'

declare const world: World
declare const release: Release
const Race = trait(required<{ laps: number }>())
const game = defineStream({ Race })
const laps: number | undefined = world.get(game.Race)?.laps
const raceId: 'Race' = game.ids.Race
const scoped = defineStream({ Race, Pilot: trait() }, { scope: 'mode', ids: { Race: 'mode.race' } })
const pilotId: 'mode.Pilot' = scoped.ids.Pilot
const prior: 'mode.race' = scoped.ids.Race
const race: typeof Race = scoped.traits[prior]
const named = defineStream({ ModuleTrackPreview: Race, GrandPrix: trait() }, { kebab: ['module'] })
const moduleId: 'module.track-preview' = named.ids.ModuleTrackPreview
const activityId: 'grand-prix' = named.ids.GrandPrix
void [race, raceId, pilotId, laps, moduleId, activityId]
void scoped.feature(scoped.Race, Requires(scoped.Pilot))
void scoped.connect(world, release, { Race: () => ({ laps: 3 }) })
// @ts-expect-error Unknown members do not resolve to arbitrary traits.
void game.Rcae
// @ts-expect-error Koota still requires the original record shape.
game.Race({ laps: 'three' })
// @ts-expect-error Direct members are immutable.
game.Race = Race
// @ts-expect-error Methods and trait bindings cannot shadow each other.
defineStream({ feature: Race })
// @ts-expect-error IDs must identify an existing member.
defineStream({ Race }, { ids: { Race: 'mode.race', Unknown: 'missing' } })
// @ts-expect-error Scoped decoders use local names.
void scoped.connect(world, release, { 'mode.race': () => ({ laps: 3 }) })
// @ts-expect-error The wire table uses scoped IDs.
void scoped.traits.Race
// @ts-expect-error Identity lookup takes a Koota trait.
game.id('Race')
const failures: StreamFailure[] = []
const onFailure: FailureReporter = (event) => failures.push(event)
void openRelease('/cdn/', { onFailure })
void game.connect(world, release, {}, { onFailure })
// @ts-expect-error Reporting cannot depend on a stack or raw exception text.
void game.connect(world, release, {}, { onFailure: (e: Error) => console.error(e.stack) })
// @ts-expect-error Dependency edges take Koota traits.
Requires('Ice')
// @ts-expect-error Demand takes a trait, never the string key.
Needs('Race')
// @ts-expect-error The decoder must produce the registered Koota record.
void game.connect(world, release, { Race: () => ({ laps: 'three' }) })
// @ts-expect-error The key has to exist in the registry.
void game.connect(world, release, { Rcae: () => ({ laps: 3 }) })
