// Check the binding against real React types. Vanilla SDK consumers need neither.
import type * as React from 'react'
import { bindReact, createScope, view, type Selected } from '@automata-pinata/stream/live'

declare const hooks: typeof React
const { useLive, useView } = bindReact(hooks)
const scope = createScope<string, Readonly<{ radius: number }>>()
const source = scope.request('planet')
const current = scope.peek('planet')
if (current.status === 'ready') {
  const mounted: number = useLive(current.live).radius
  void mounted
}
const radius: number = useLive(source, () => ({ radius: 64 })).radius
void radius
// @ts-expect-error A mismatched hydration snapshot must not widen the live value.
useLive(source, () => ({ radius: '64' }))
// @ts-expect-error A promise of plain data cannot receive later commits.
useLive(Promise.resolve({ radius: 64 }))
// @ts-expect-error The hook preserves readonly snapshots.
useLive(source).radius = 42

const fields = view({ body: 'planet' })
const inspector = view({ planet: fields })
declare const data: Selected<typeof inspector>
void useView(fields, data.planet).body
// @ts-expect-error The child is opaque until read with its matching view.
void data.planet.body
// @ts-expect-error The reference belongs to fields, not the outer inspector.
useView(inspector, data.planet)
