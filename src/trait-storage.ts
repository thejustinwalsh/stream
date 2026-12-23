// Mirror the scalar columns Koota creates, including native float rounding.
// The single-element columns never escape or retain an application reference.
const Half = (globalThis as { Float16Array?: new (size: number) => { [index: number]: number } }).Float16Array
const columns = {
  f16: Half && new Half(1),
  f32: new Float32Array(1),
  f64: new Float64Array(1),
  i8: new Int8Array(1),
  i16: new Int16Array(1),
  i32: new Int32Array(1),
  u8: new Uint8Array(1),
  u16: new Uint16Array(1),
  u32: new Uint32Array(1),
}
export type Storage = keyof typeof columns
export const storage = new Map<Function, Storage>()
for (const key of Object.keys(columns) as Storage[]) {
  const column = columns[key]
  if (column) storage.set(column.constructor, key)
}

/** Convert before publishing so consumers and the next Koota query see the same value. */
export function storedNumber(type: Storage, value: number) {
  const column = typeof type === 'string' && Object.hasOwn(columns, type) && columns[type]
  if (!column || !Number.isFinite(value)) throw Error('Invalid Stream numeric field')
  column[0] = value
  const stored = column[0]
  if (
    !Number.isFinite(stored) ||
    (type === 'f16' && Math.abs(value) > 65504) ||
    (type === 'f32' && Math.abs(value) > 3.4028234663852886e38) ||
    (type[0] !== 'f' && stored !== value)
  )
    throw Error('Stream numeric field out of range for ' + type)
  return stored
}
