import { z } from 'zod'

// The development bridge accepts identifiers and resource metadata only.
// In particular a graph node has no data field, executable, source URL or bytes.
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.int().nonnegative()
const instant = z.int().min(-8.64e15).max(8.64e15)
const name = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\w .-]+$/)
const line = z
  .string()
  .max(160)
  .regex(/^[^\r\n]*$/)
const asset = z.object({ id, hash, size: count, type: id.optional() })
const node = z.object({
  id,
  parent: id.nullable(),
  requires: z.array(id).max(4096),
  capability: z.string().min(1).max(128).nullable(),
  revision: hash.nullable(),
  status: z.enum(['eligible', 'blocked']),
  reason: id.nullable(),
  order: count.nullable(),
  output: id.optional(),
  outputOrder: z.int().optional(),
  demanded: z.boolean(),
  assets: z.array(asset).max(8192),
  start: instant.nullable(),
  end: instant.nullable(),
  alongside: id.nullish(),
  activate: z.enum(['nextFrame', 'nextHeat']).optional(),
})
export const graphSchema = z.object({
  schema: z.literal(1),
  revision: hash,
  sequence: count.nullable(),
  at: instant,
  nextChange: instant.nullable(),
  nodes: z.array(node).max(8192),
})
const connection = z.object({
  name,
  active: z.array(id),
  staged: z.array(id),
  revision: hash.nullable(),
  stagedRevision: hash.nullable(),
  blocked: z.array(z.object({ id, reason: id })),
  stats: z.object({ bytes: count, objects: count, running: count, queued: count }),
  activeVersions: z.record(id, hash).optional(),
  stagedVersions: z.record(id, hash).optional(),
})
const world = z.object({
  id,
  state: z.enum(['detail', 'proxy', 'loading', 'retiring', 'hidden']),
  distance: z.number().nonnegative().nullable(),
})
const event = z.object({ at: instant, kind: id, id: id.optional(), detail: line.optional() })
export const snapshotSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/),
  name,
  graph: graphSchema,
  connections: z.array(connection).max(64),
  worlds: z.array(world).max(1024),
  events: z.array(event).max(120),
  metrics: z
    .record(id, z.union([line, z.number(), z.boolean()]))
    .refine((obj) => Object.keys(obj).length <= 64),
})
export const sessionSchema = snapshotSchema.extend({ updatedAt: instant, online: z.boolean() })
export const stateSchema = z.object({
  schema: z.literal(1),
  now: instant,
  sessions: z.array(sessionSchema).max(16),
})
