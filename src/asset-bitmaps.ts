// A worker message transfers each bitmap once, even when its result contains
// cycles or aliases. Track the transferred handles separately from the public
// value so cleanup never walks a host object or evaluates its properties.
const compounds = new WeakMap<object, ImageBitmap[]>()

export function rememberBitmaps(value: unknown, bitmaps?: ImageBitmap[]) {
  if (!bitmaps?.length) return
  if (value && typeof value === 'object') compounds.set(value, bitmaps)
  else for (const bitmap of bitmaps) bitmap.close()
}

export function retire(value: unknown) {
  if (!value || typeof value !== 'object' || typeof ImageBitmap === 'undefined') return
  const bitmaps = compounds.get(value)
  if (bitmaps) {
    compounds.delete(value)
    for (const bitmap of bitmaps) bitmap.close()
  } else if (value instanceof ImageBitmap) value.close()
}
