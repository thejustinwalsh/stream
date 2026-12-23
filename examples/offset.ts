// Add twice the offset to the first three samples.
export default function offset(value: number, index: number, amount: number): number {
  return index >>> 0 < 3 ? (value + Math.imul(amount, 2)) | 0 : value
}
