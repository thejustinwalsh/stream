// Apply a pulse every third tick, including tick zero.
export default function pulse(value: number, tick: number, amount: number): number {
  return tick % 3 === 0 ? (value + amount) | 0 : value
}
