// A deployment compiles the eligible web projection once. The edge reads
// only metadata until ESM, a worker or a media element demands an object.
export type ApplicationFile = {
  hash: string
  size: number
  imports: string[]
  lazy: string[]
  peers: string[]
}
export type ApplicationProjection = { schema: 1; state: string; files: Record<string, ApplicationFile> }
const digest = /^[a-f0-9]{64}$/
export function openApplication(input: ApplicationProjection) {
  if (input?.schema !== 1 || !digest.test(input.state) || !Object.hasOwn(input.files, 'index.html'))
    throw Error('Invalid application projection')
  const files = new Map(Object.entries(input.files))
  for (const [path, ref] of files) {
    if (
      !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) ||
      path.split('/').some((s) => s.startsWith('.')) ||
      !digest.test(ref.hash) ||
      !Number.isSafeInteger(ref.size) ||
      ref.size < 0
    )
      throw Error('Invalid application object')
    for (const edges of [ref.imports, ref.lazy, ref.peers]) {
      if (!Array.isArray(edges) || edges.some((p) => !files.has(p)))
        throw Error('Missing application dependency')
      Object.freeze(edges)
    }
    Object.freeze(ref)
  }
  return {
    state: input.state,
    file: (path: string) => files.get(path),
    async verify(path: string, bytes: ArrayBuffer) {
      const ref = files.get(path)
      if (!ref || bytes.byteLength !== ref.size) throw Error('Missing or incomplete application file')
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      if (Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('') !== ref.hash)
        throw Error('Application digest mismatch')
      return ref
    },
  }
}
