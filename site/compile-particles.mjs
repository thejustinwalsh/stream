import { compileGraph } from '@automata-pinata/stream/compiler'

// The browser needs the plan and its two palette bytes, never the Node compiler.
export async function compileParticles() {
  const { plan, blobs } = await compileGraph(new URL('../examples/glow.stream.ts', import.meta.url))
  const objects = Object.fromEntries(Array.from(blobs, ([hash, bytes]) => [hash, [...bytes]]))
  return { plan, objects }
}
