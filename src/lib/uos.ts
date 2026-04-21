/**
 * Universal Agent Operating System — canonical enums, Zod schemas, helpers.
 *
 * Source of truth: /Users/minihive/HIVE-AGENTS/UNIVERSAL-AGENT-OPERATING-SYSTEM.md
 *
 * This module is the ONLY place the cockpit defines:
 *   - the 7-status enum
 *   - the 6 canonical departments
 *   - the 5-level hierarchy (Owner → Governor → Chief → Lead → Worker)
 *   - the 17-field Agent Activity Log shape
 *   - the 12-field Agent Identity shape
 *   - the canonical Task Card fields
 *   - the legacy → canonical status migration map
 *
 * Every route, widget, and migration that touches agent/task state must import
 * from here. Do NOT re-declare these enums anywhere else — if a new value is
 * needed, update this file and propagate.
 */

import { z } from 'zod'

// ---------------------------------------------------------------------------
// 1. Owner + Governor constants (UOS §3)
// ---------------------------------------------------------------------------

/** Level 0 — Owner (construction-site: the owner). */
export const UOS_OWNER_NAME = 'Garfield Lawrence' as const

/** Level 1 — Executive Governor / Lead Agent. "David" is HIVE-1. */
export const UOS_GOVERNOR_NAME = 'David' as const

/** Legacy alias retained for runtime-compat only. Do not use for new code. */
export const UOS_GOVERNOR_LEGACY_ALIAS = 'Brian' as const

// ---------------------------------------------------------------------------
// 2. The 7-Status Enum (UOS §5 Rule 6)
// ---------------------------------------------------------------------------

export const UOS_STATUSES = [
  'queued',
  'in_progress',
  'blocked',
  'completed',
  'failed',
  'needs_review',
  'handed_off',
] as const

export type UOSStatus = (typeof UOS_STATUSES)[number]

export const uosStatusSchema = z.enum(UOS_STATUSES)

/** Taskboard presentation map (UOS §5 Rule 6). */
export const UOS_STATUS_LABEL: Record<UOSStatus, string> = {
  queued: 'QUEUED',
  in_progress: '🔄 IN FLIGHT',
  blocked: '⏸ BLOCKED',
  completed: '✅ SHIPPED',
  failed: '🔴 FAILED',
  needs_review: '👀 NEEDS REVIEW',
  handed_off: '🔄 HANDOFF',
}

// ---------------------------------------------------------------------------
// 3. The 6-Department Enum (UOS §4)
// ---------------------------------------------------------------------------

export const UOS_DEPARTMENTS = [
  'Product',
  'Proof',
  'Content',
  'Distribution',
  'Recon',
  'Community',
] as const

export type UOSDepartment = (typeof UOS_DEPARTMENTS)[number]

export const uosDepartmentSchema = z.enum(UOS_DEPARTMENTS)

/** What each department owns (short labels for widgets). UOS §4. */
export const UOS_DEPARTMENT_OWNS: Record<UOSDepartment, string> = {
  Product: 'offers, packaging, pricing, deliverables, storefront, buyer path',
  Proof: 'demos, case studies, scans, before/after, QA evidence, video proof',
  Content: 'blogs, scripts, educational assets, lead magnets, social concepts',
  Distribution: 'publishing, scheduling, outreach, campaign deployment, traffic',
  Recon: 'market research, pain points, competitors, signals, trend monitoring',
  Community: 'group engagement, replies, audience trust, retention, support',
}

// ---------------------------------------------------------------------------
// 4. The 5-Level Hierarchy (UOS §3)
// ---------------------------------------------------------------------------

export const UOS_HIERARCHY_LEVELS = [
  'Owner', // L0 — Garfield Lawrence
  'Governor', // L1 — David / HIVE-1 (Lead Agent / Executive Governor)
  'Chief', // L2 — six chiefs, one per department
  'Lead', // L3 — repeatable-workflow managers
  'Worker', // L4 — narrow executors
] as const

export type UOSHierarchyLevel = (typeof UOS_HIERARCHY_LEVELS)[number]

export const uosHierarchyLevelSchema = z.enum(UOS_HIERARCHY_LEVELS)

/** Numeric L0-L4 encoding used in agents.hierarchy_level. */
export const UOS_HIERARCHY_NUMBER: Record<UOSHierarchyLevel, 0 | 1 | 2 | 3 | 4> = {
  Owner: 0,
  Governor: 1,
  Chief: 2,
  Lead: 3,
  Worker: 4,
}

/** Accept either the word or the L0/L1/... prefix and return the canonical enum. */
export function normalizeHierarchyLevel(value: string | null | undefined): UOSHierarchyLevel | null {
  if (!value) return null
  const v = String(value).trim()
  // Direct match
  const direct = UOS_HIERARCHY_LEVELS.find((lvl) => lvl.toLowerCase() === v.toLowerCase())
  if (direct) return direct
  // L0-L4 prefix match
  const numMatch = v.match(/^L?(\d)/i)
  if (numMatch) {
    const n = Number(numMatch[1])
    const entry = (Object.entries(UOS_HIERARCHY_NUMBER) as [UOSHierarchyLevel, number][]).find(
      ([, num]) => num === n,
    )
    if (entry) return entry[0]
  }
  return null
}

// ---------------------------------------------------------------------------
// 5. Canonical Chiefs (UOS §3 Level 2)
// ---------------------------------------------------------------------------

export const UOS_CHIEF_TITLES: Record<UOSDepartment, string> = {
  Product: 'Chief Product',
  Proof: 'Chief Proof',
  Content: 'Chief Content',
  Distribution: 'Chief Distribution',
  Recon: 'Chief Recon',
  Community: 'Chief Community',
}

// ---------------------------------------------------------------------------
// 6. Agent Activity Log — the 17 canonical fields (UOS §6, §8)
// ---------------------------------------------------------------------------

/**
 * Shape of a single post to POST /api/agent-actions.
 * Field names match the UOS JSON log spec (§8) so cross-platform agents
 * (OpenClaw, Cowork, Codex, Claude, Hermes) can speak the same wire format.
 */
export const agentActivityLogSchema = z.object({
  timestamp: z
    .union([z.string(), z.number(), z.date()])
    .optional()
    .describe('ISO string, unix seconds, or Date. Server fills if missing.'),
  agent_name: z.string().min(1).max(120),
  role: z.string().max(200).optional(),
  department: uosDepartmentSchema.optional(),
  platform: z.string().max(80).optional(),
  task: z.string().min(1).max(2000),
  why: z.string().max(2000).optional(),
  input_trigger: z.string().max(2000).optional(),
  actions_taken: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('String or array; arrays are JSON-stringified on write.'),
  output_produced: z.string().max(4000).optional(),
  result: z.string().max(2000).optional(),
  evidence_artifact: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('URL, path, or list of them.'),
  status: uosStatusSchema.default('in_progress'),
  kpi_affected: z.union([z.string(), z.array(z.string())]).optional(),
  issues: z.union([z.string(), z.array(z.string())]).optional(),
  next_step: z.string().max(2000).optional(),
  handoff_to: z.string().max(200).optional(),
  // Non-canonical but useful: lets us trace which session posted the log.
  source_session: z.string().max(200).optional(),
})

export type AgentActivityLogInput = z.infer<typeof agentActivityLogSchema>

/** Normalize string-or-array fields to JSON-safe strings for the DB write. */
export function stringifyListField(v: string | string[] | null | undefined): string | null {
  if (v == null) return null
  if (Array.isArray(v)) return JSON.stringify(v)
  return v
}

// ---------------------------------------------------------------------------
// 7. Agent Identity — the 12 canonical fields (UOS §13)
// ---------------------------------------------------------------------------

/**
 * Shape of a POST /api/agents/register body. Every platform should use these
 * field names so a single agents row describes the agent identically whether
 * it registered itself from Cowork, OpenClaw, Codex, or raw curl.
 */
export const agentIdentitySchema = z.object({
  agent_name: z.string().min(1).max(120),
  platform: z.string().max(80).optional().describe('system / runtime, e.g. "cowork", "openclaw"'),
  business_role: z.string().max(200).optional(),
  hierarchy_level: uosHierarchyLevelSchema.optional(),
  department: uosDepartmentSchema.optional(),
  reports_to: z.string().max(120).optional(),
  responsible_for: z.union([z.string(), z.array(z.string())]).optional(),
  not_responsible_for: z.union([z.string(), z.array(z.string())]).optional(),
  primary_kpis: z.union([z.string(), z.array(z.string())]).optional(),
  required_outputs: z.union([z.string(), z.array(z.string())]).optional(),
  default_status_format: z.string().max(80).optional(),
  handoff_targets: z.union([z.string(), z.array(z.string())]).optional(),
})

export type AgentIdentityInput = z.infer<typeof agentIdentitySchema>

// ---------------------------------------------------------------------------
// 8. Task Card — canonical fields on tasks table (UOS §9)
// ---------------------------------------------------------------------------

/**
 * The subset of task columns that map to the canonical UOS Task Card.
 * Routes that accept task create/update should merge this into the request body
 * so every task row is legible to any agent platform.
 */
export const taskCardUosFieldsSchema = z.object({
  department: uosDepartmentSchema.optional(),
  owner_role: z.string().max(200).optional(),
  hierarchy_level: uosHierarchyLevelSchema.optional(),
  why: z.string().max(2000).optional(),
  next_step: z.string().max(2000).optional(),
  handoff_to: z.string().max(200).optional(),
  evidence: z.union([z.string(), z.array(z.string())]).optional(),
  kpi_affected: z.union([z.string(), z.array(z.string())]).optional(),
  status: uosStatusSchema.optional(),
})

export type TaskCardUosFields = z.infer<typeof taskCardUosFieldsSchema>

// ---------------------------------------------------------------------------
// 9. Legacy status → canonical status mapping (used by migration 045)
// ---------------------------------------------------------------------------

/**
 * Old Mission Control / HIVE statuses we backfill into the 7-UOS enum.
 * Unknown values return null so callers can decide (keep-as-is or reject).
 */
const LEGACY_STATUS_MAP: Record<string, UOSStatus> = {
  // taskboard-shaped
  inbox: 'queued',
  assigned: 'queued',
  planned: 'queued',
  unclaimed: 'queued',
  todo: 'queued',
  pending: 'queued',

  in_flight: 'in_progress',
  'in-flight': 'in_progress',
  active: 'in_progress',
  doing: 'in_progress',
  wip: 'in_progress',

  paused: 'blocked',
  waiting: 'blocked',

  review: 'needs_review',
  quality_review: 'needs_review',
  qa: 'needs_review',

  done: 'completed',
  shipped: 'completed',
  resolved: 'completed',

  error: 'failed',
  broken: 'failed',

  handoff: 'handed_off',
  'handed-off': 'handed_off',
}

/**
 * Normalize any legacy/freeform status string into one of the 7 UOS statuses.
 * Returns null if the input doesn't match anything known — caller decides.
 */
export function mapLegacyStatus(value: string | null | undefined): UOSStatus | null {
  if (!value) return null
  const v = String(value).trim().toLowerCase()
  // Already canonical?
  if ((UOS_STATUSES as readonly string[]).includes(v)) return v as UOSStatus
  return LEGACY_STATUS_MAP[v] ?? null
}

/** Convenience: assert a value is a canonical UOS status. */
export function isUOSStatus(value: unknown): value is UOSStatus {
  return typeof value === 'string' && (UOS_STATUSES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// 10. Short exported view-model for Hierarchy / Department widgets
// ---------------------------------------------------------------------------

export interface HierarchyNodeVM {
  level: UOSHierarchyLevel
  levelNumber: 0 | 1 | 2 | 3 | 4
  name: string
  role: string
  department?: UOSDepartment
  reports_to?: string
}

/** The always-present top of the org chart. Everything else comes from the DB. */
export const UOS_STATIC_HIERARCHY_ROOT: HierarchyNodeVM[] = [
  {
    level: 'Owner',
    levelNumber: 0,
    name: UOS_OWNER_NAME,
    role: 'Owner',
  },
  {
    level: 'Governor',
    levelNumber: 1,
    name: UOS_GOVERNOR_NAME,
    role: 'Lead Agent / Executive Governor (HIVE-1)',
    reports_to: UOS_OWNER_NAME,
  },
]
