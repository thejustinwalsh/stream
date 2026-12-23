export default function scale(value: number, _tick: number, factor: number): number {
  return Math.imul(value, factor)
}
