import init, { decodeImportBlobMeta } from '#stream-loro'
export { LoroDoc, VersionVector } from '#stream-loro'

// Both the declaration map and the release tree use the same Wasm instance.
// The Node entry initializes itself synchronously.
if (typeof init === 'function') await init()

export function importMode(bytes) {
  const meta = decodeImportBlobMeta(bytes, true)
  meta.partialStartVersionVector.free()
  meta.partialEndVersionVector.free()
  return meta.mode
}
