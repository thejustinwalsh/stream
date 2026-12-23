// Limit the launch bonus to the first three unsigned ticks.
export default function launch(value: number, tick: number, bonus: number): number {
  return tick >>> 0 < 3 ? (value + Math.imul(bonus, 2)) | 0 : value
}
