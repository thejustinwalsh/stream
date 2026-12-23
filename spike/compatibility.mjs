import { normalizeTreeRow, projectTree } from './projection.mjs'

const instant = (value) => Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15
const token = (value) => typeof value === 'string' && /^[!-~]{1,128}$/.test(value)
const name = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)

function audience(profiles) {
  if (!Array.isArray(profiles) || !profiles.length) throw Error('Expected supported runtime profiles')
  const seen = new Set()
  return Array.from(profiles, ({ id, role, capabilities, processors }) => {
    if (!token(id) || seen.has(id) || !['server', 'client'].includes(role))
      throw Error('Invalid runtime profile')
    if (!Array.isArray(capabilities) || !Array.from(capabilities).every(token))
      throw Error('Invalid profile capabilities')
    if (processors !== undefined && (!Array.isArray(processors) || !Array.from(processors).every(name)))
      throw Error('Invalid profile processors')
    seen.add(id)
    return { id, role, capabilities: new Set(capabilities), processors: processors && new Set(processors) }
  })
}

function targets(rows, requirements, at) {
  if (!instant(at) || !Array.isArray(requirements) || !requirements.length)
    throw Error('Expected a compatibility clock and requirements')
  const result = []
  for (const [requirement, rule] of requirements.entries()) {
    const { channel, roots = [], start = at, end } = rule
    if (
      !instant(start) ||
      (end !== undefined && (!instant(end) || (rule.start !== undefined && start >= end)))
    )
      throw Error('Invalid compatibility interval')
    if (
      !Array.isArray(roots) ||
      !Array.from(roots).every(name) ||
      (channel === undefined ? !roots.length : !name(channel))
    )
      throw Error('Expected a channel or explicit roots')
    const interval = { requirement, start: Math.max(at, start), end: end ?? Infinity }
    for (const root of new Set(roots)) result.push({ ...interval, root, candidates: [root] })
    if (channel) {
      // Match the authority's first eligible alternative in authored preorder.
      const candidates = rows.filter((row) => row.channel === channel).map((row) => row.id)
      result.push({ ...interval, channel, candidates })
    }
  }
  return result
}

// Follow blocked prerequisites to the concrete cause. A supported consumer
// can fail because a prerequisite several edges away lacks an operation.
function diagnose(ids, graph, plan) {
  const blocked = []
  const missing = new Set()
  const processors = new Set()
  const pending = new Set(ids)
  for (const id of pending) {
    if (plan.active.has(id)) continue
    const row = graph.get(id)
    const reason = plan.reasons.get(id) ?? 'missing'
    if (row && ['unsupported', 'dependency', 'missing', 'processor'].includes(reason)) {
      if (row.parent !== null) pending.add(row.parent)
      for (const ref of row.requires) pending.add(ref)
      if (reason === 'processor') {
        for (const { capability, assets } of row.variants) {
          if (!plan.capabilities.has(capability)) continue
          for (const { type } of assets) if (type && !plan.processors.has(type)) processors.add(type)
        }
      } else if (reason === 'unsupported') {
        for (const variant of row.variants) missing.add(variant.capability)
      } else continue
    }
    blocked.push({ id, reason })
  }
  return {
    blocked,
    missingCapabilities: [...missing].sort(),
    ...(processors.size && { missingProcessors: [...processors].sort() }),
  }
}

export function checkCompatibility(input, { profiles, requirements, at }) {
  const rows = input.map(normalizeTreeRow)
  const graph = new Map(rows.map((row) => [row.id, row]))
  const runtimes = audience(profiles)
  const checks = targets(rows, requirements, at)
  const all = new Set(rows.flatMap((row) => row.variants.map((v) => v.capability)))
  const shared = new Set([...all].filter((op) => runtimes.every(({ capabilities }) => capabilities.has(op))))
  const declared = runtimes.map((p) => p.processors).filter(Boolean)
  const commonProcessors = declared.length
    ? new Set([...declared[0]].filter((type) => declared.every((p) => p.has(type))))
    : undefined
  // Between successive starts and exclusive ends every eligibility predicate
  // is constant. Test the left edge of each interval, including future ones.
  const times = new Set(checks.map((check) => check.start))
  for (const { start, end } of rows) {
    if (start !== undefined) times.add(start)
    if (end !== undefined) times.add(end)
  }
  const issues = new Map()
  for (const time of [...times].sort((a, b) => a - b)) {
    const due = checks.filter((check) => check.start <= time && time < check.end)
    if (!due.length) continue
    const cache = new Map()
    function project(capabilities, processors) {
      const key = JSON.stringify([[...capabilities].sort(), processors && [...processors].sort()])
      if (!cache.has(key)) {
        const plan = projectTree(rows, { now: time, capabilities, processors })
        cache.set(key, {
          capabilities,
          processors,
          active: new Set(plan.active.map((feature) => feature.id)),
          reasons: new Map(plan.blocked.map((feature) => [feature.id, feature.reason])),
        })
      }
      return cache.get(key)
    }
    const unrestricted = project(all)
    const individual = runtimes.map((profile) => ({
      profile,
      plan: project(profile.capabilities, profile.processors),
    }))
    const mixed = project(shared, commonProcessors)
    for (const { requirement, channel, root, candidates } of due) {
      // Even an imaginary runtime with every declared operation cannot
      // repair a removed dependency, disabled world or gap in a schedule.
      const viable = candidates.filter((id) => unrestricted.active.has(id))
      function report(reason, affected, plan) {
        const roles = new Set(affected.map((p) => p.role))
        const issue = {
          requirement,
          ...(channel ? { channel } : { root }),
          reason,
          profiles: affected.map((p) => p.id),
          ...(roles.size === 1 && { role: affected[0].role }),
          ...(candidates.length
            ? diagnose(viable.length ? viable : candidates, graph, plan)
            : { blocked: [{ id: channel, reason: 'missing' }], missingCapabilities: [] }),
        }
        const key = JSON.stringify(issue)
        if (!issues.has(key)) issues.set(key, { at: time, ...issue })
      }
      if (!viable.length) {
        report('content', runtimes, unrestricted)
        continue
      }
      const eligible = (plan) => candidates.find((id) => plan.active.has(id))
      let soloFailure = false
      for (const { profile, plan } of individual) {
        if (eligible(plan)) continue
        soloFailure = true
        report('upgrade', [profile], plan)
      }
      if (!soloFailure && !eligible(mixed)) report('no-common-world', runtimes, mixed)
    }
  }
  return { ok: issues.size === 0, issues: [...issues.values()] }
}
