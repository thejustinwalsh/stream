import { compileGraph } from '@automata-pinata/stream/compiler'

const races = [
  { version: 1, title: 'Race results', points: [10, 8, 6] },
  { version: 2, title: 'Night Cup', points: [20, 16, 12] },
]

export async function compileBatch(releases = races) {
  const source = new URL('./batch.stream.ts', import.meta.url)
  return Promise.all(
    releases.map(async (data) => {
      const race = new TextEncoder().encode(JSON.stringify(data))
      const { plan, blobs } = await compileGraph(source, { inputs: { race } })
      const objects = Object.fromEntries(Array.from(blobs, ([hash, bytes]) => [hash, [...bytes]]))
      return { version: data.version, plan, objects }
    }),
  )
}
