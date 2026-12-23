import { verifyPlan } from './plan.mjs'

export const sha = /^[a-f0-9]{64}$/
export function parseHead(bytes) {
  return releaseHead(JSON.parse(bytes))
}

export function releaseHead(value) {
  const { schema, hash, revision, sequence } = value ?? {}
  if (
    schema !== 1 ||
    typeof hash !== 'string' ||
    !sha.test(hash) ||
    typeof revision !== 'string' ||
    !sha.test(revision) ||
    (sequence !== undefined && (!Number.isSafeInteger(sequence) || sequence < 1))
  )
    throw Error('Invalid Stream head')
  return Object.freeze({ schema, revision, hash, ...(sequence !== undefined && { sequence }) })
}

export function objectIndex(head, plan) {
  if (!verifyPlan(plan) || plan.revision !== head.revision) throw Error('Plan revision mismatch')
  const sizes = new Map()
  for (const { assets } of plan.groups) {
    for (const { hash, size } of assets) {
      if (sizes.has(hash) && sizes.get(hash) !== size) throw Error('Conflicting sizes for ' + hash)
      sizes.set(hash, size)
    }
  }
  return sizes
}
