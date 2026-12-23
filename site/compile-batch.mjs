import { compileGraph } from '@automata-pinata/stream/compiler'

export async function compileBatch() {
  const source = new URL('./batch.stream.ts', import.meta.url)
  return Promise.all(
    [1, 2].map(async (version) => {
      const { plan, blobs } = await compileGraph(source, { inputs: { version } })
      const objects = Object.fromEntries(Array.from(blobs, ([hash, bytes]) => [hash, [...bytes]]))
      return { version, plan, objects }
    }),
  )
}
