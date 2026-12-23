import test from 'node:test'

// Independent seeds keep every failure reproducible with a single case, even
// when filtering tests or increasing the number of runs. No global RNG state.
function setting(name, fallback, minimum) {
  const value = process.env[name] ?? String(fallback)
  if (!/^\d+$/.test(value) || Number(value) < minimum || Number(value) > 0xffffffff)
    throw RangeError(name + ' must be an integer in ' + minimum + '..4294967295')
  return Number(value)
}

const base = setting('STREAM_PROPERTY_SEED', 20261220, 0)
const runs = setting('STREAM_PROPERTY_RUNS', 48, 1)

// Mulberry32. Keep all arithmetic deterministic across Node platforms.
function random(seed) {
  function int(limit) {
    let x = (seed = (seed + 0x6d2b79f5) >>> 0)
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 2 ** 32) * limit)
  }
  return { int, pick: (xs) => xs[int(xs.length)] }
}

export function property(name, check) {
  test(name + ' (' + runs + ' cases from seed ' + base + ')', async (t) => {
    for (let index = 0; index < runs; index++) {
      const seed = (base + Math.imul(index, 0x9e3779b9)) >>> 0
      let step = 'setup'
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Property case did not settle')), 5000)
      })
      try {
        const trace = (label) => {
          step = label
        }
        await Promise.race([check(random(seed), trace), timeout])
      } catch (error) {
        t.diagnostic('Failed at ' + step)
        t.diagnostic('Replay from the Stream package directory')
        t.diagnostic('STREAM_PROPERTY_SEED=' + seed + ' STREAM_PROPERTY_RUNS=1 npm run test:property')
        throw error
      } finally {
        clearTimeout(timer)
      }
    }
  })
}
