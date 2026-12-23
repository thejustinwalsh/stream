export type AssetResult<T = unknown> = {
  value: T
  /** Supply the full transfer list for compound results. */
  transfer?: Transferable[]
}

export type AssetProcessor<T = unknown> = (buffer: ArrayBuffer) => AssetResult<T> | Promise<AssetResult<T>>

type Request = { id: number; type: string; buffer: ArrayBuffer }

function floats(buffer: ArrayBuffer) {
  if (buffer.byteLength % 4) throw RangeError('Incomplete f32 asset')
  // Convert little-endian input to native order in the worker-owned buffer.
  const input = new DataView(buffer)
  const value = new Float32Array(buffer)
  for (let i = 0; i < value.length; i++) {
    const sample = input.getFloat32(i * 4, true)
    if (!Number.isFinite(sample)) throw RangeError('Non-finite f32 asset')
    value[i] = sample
  }
  return { value }
}

function transfers(value: unknown): Transferable[] {
  if (ArrayBuffer.isView(value)) value = value.buffer
  if (value instanceof ArrayBuffer) return [value]
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) return [value]
  return []
}

/** Call once in a dedicated module worker. Only host code supplies processors. */
export function installAssetWorker(processors: Readonly<Record<string, AssetProcessor>> = {}) {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  const registry: Record<string, AssetProcessor> = {
    bytes: (buffer) => ({ value: new Uint8Array(buffer) }),
    text: (buffer) => ({ value: utf8.decode(buffer) }),
    json: (buffer) => ({ value: JSON.parse(utf8.decode(buffer)) }),
    image: async (buffer) => ({ value: await createImageBitmap(new Blob([buffer])) }),
    f32: floats,
    ...processors,
  }
  self.onmessage = async ({ data }: MessageEvent<Request>) => {
    if (!Number.isSafeInteger(data?.id)) return
    const { id, type, buffer } = data
    let transfer: Transferable[] = []
    try {
      if (typeof type !== 'string' || !Object.hasOwn(registry, type)) throw TypeError('Unknown asset type')
      if (!(buffer instanceof ArrayBuffer)) throw TypeError('Expected an asset buffer')
      const { value, transfer: list } = await registry[type](buffer)
      if (list !== undefined && !Array.isArray(list)) throw TypeError('Invalid asset transfer list')
      transfer = list ?? transfers(value)
      if (value === undefined) throw TypeError('Asset processor returned no value')
      // The receiver owns only transferred handles. The structured clone
      // preserves their identity across both fields of this message.
      const bitmaps =
        list && typeof ImageBitmap !== 'undefined'
          ? list.filter((item) => item instanceof ImageBitmap)
          : undefined
      self.postMessage({ id, ok: true, value, bitmaps }, { transfer })
    } catch (error) {
      // A failed structured clone leaves the transferables with this worker.
      for (const item of new Set(transfer))
        if (typeof ImageBitmap !== 'undefined' && item instanceof ImageBitmap) item.close()
      self.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : 'Asset processing failed',
      })
    }
  }
}
