/**
 * /api/agents/register — Canonical UOS Agent Registration endpoint.
 *
 * This is THE entry point any platform (Cowork, OpenClaw, Codex, Claude, Hermes,
 * raw curl) uses to announce an agent's identity to Mission Control. The body
 * schema is the 12-field Agent Identity contract defined in
 * `/Users/minihive/HIVE-AGENTS/UNIVERSAL-AGENT-OPERATING-SYSTEM.md` §13, merged
 * with the pre-UOS legacy fields (name, role, capabilities, framework) so
 * existing callers keep working.
 *
 * Source of truth for the 12 identity fields: `src/lib/uos.ts`
 *   → `agentIdentitySchema` (Zod)
 *   → `stringifyListField` (array → JSON helper)
 *
 * Columns written are the ones added by migration 044_uos_agent_identity:
 *   department, hierarchy_level, reports_to, responsible_for,
 *   not_responsible_for, primary_kpis, required_outputs,
 *   default_status_format, handoff_targets, platform
 * (All nullable — the endpoint is idempotent and backward-compatible.)
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getDatabase, db_helpers, logAuditEvent } from '@/lib/db'
import { requireRole } from '@/lib/auth'
import { selfRegisterLimiter } from '@/lib/rate-limit'
import { eventBus } from '@/lib/event-bus'
import { logger } from '@/lib/logger'
import { agentIdentitySchema, stringifyListField } from '@/lib/uos'

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/
const VALID_ROLES = ['coder', 'reviewer', 'tester', 'devops', 'researcher', 'assistant', 'agent']

// ---------------------------------------------------------------------------
// Body schema: legacy fields ∪ 12-field UOS identity (agentIdentitySchema).
// `agent_name` (UOS) and `name` (legacy) are both accepted; at least one must
// be present. All UOS identity fields are optional on the wire — missing ones
// land as NULL in the new `agents` columns (migration 044_uos_agent_identity).
// ---------------------------------------------------------------------------
const legacyRegisterSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  role: z.string().min(1).max(100).optional(),
  capabilities: z.array(z.string().min(1).max(200)).max(100).optional(),
  framework: z.string().max(100).optional(),
})

// agentIdentitySchema's `agent_name` is required; relax to optional for the
// merged body so the legacy `name` can satisfy it. We assert presence of one
// below and reject 400 otherwise.
const uosIdentityPartialSchema = agentIdentitySchema.partial()

const registerBodySchema = z.intersection(legacyRegisterSchema, uosIdentityPartialSchema)

type RegisterBody = z.infer<typeof registerBodySchema>

// ---------------------------------------------------------------------------
// POST /api/agents/register
// ---------------------------------------------------------------------------
export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const limited = selfRegisterLimiter(request)
  if (limited) return limited

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: 'Request body required' }, { status: 400 })
  }

  const parsed = registerBodySchema.safeParse(raw)
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    return NextResponse.json({ error: 'Validation failed', details }, { status: 400 })
  }
  const body: RegisterBody = parsed.data

  // Accept either the new `agent_name` (UOS) or the legacy `name` field.
  const resolvedName = (body.agent_name ?? body.name ?? '').trim()
  const role = (body.role ?? body.business_role ?? 'agent').trim()
  const capabilities = Array.isArray(body.capabilities) ? body.capabilities : []
  const framework = body.framework ? body.framework.trim() : null

  if (!resolvedName || !NAME_RE.test(resolvedName)) {
    return NextResponse.json(
      {
        error:
          'Invalid agent name. Use 1-63 alphanumeric characters, dots, hyphens, or underscores. Must start with alphanumeric.',
      },
      { status: 400 },
    )
  }

  if (!VALID_ROLES.includes(role)) {
    return NextResponse.json(
      { error: `Invalid role. Use: ${VALID_ROLES.join(', ')}` },
      { status: 400 },
    )
  }

  // UOS identity columns — nullable; stringify array-valued fields per UOS §13.
  const uosColumns = {
    department: body.department ?? null,
    hierarchy_level: body.hierarchy_level ?? null,
    reports_to: body.reports_to ?? null,
    responsible_for: stringifyListField(body.responsible_for ?? null),
    not_responsible_for: stringifyListField(body.not_responsible_for ?? null),
    primary_kpis: stringifyListField(body.primary_kpis ?? null),
    required_outputs: stringifyListField(body.required_outputs ?? null),
    default_status_format: body.default_status_format ?? null,
    handoff_targets: stringifyListField(body.handoff_targets ?? null),
    platform: body.platform ?? null,
  }

  try {
    const db = getDatabase()
    const workspaceId = auth.user.workspace_id ?? 1
    const now = Math.floor(Date.now() / 1000)

    // Idempotent: if the agent already exists, refresh last_seen/status and
    // patch any UOS identity fields the caller supplied. Missing fields are
    // left untouched so partial re-registrations don't erase prior data.
    const existing = db
      .prepare('SELECT * FROM agents WHERE name = ? AND workspace_id = ?')
      .get(resolvedName, workspaceId) as any | undefined

    if (existing) {
      // Only update UOS columns the caller actually sent (non-null in uosColumns).
      const patchEntries = Object.entries(uosColumns).filter(([, v]) => v !== null)
      const patchSql = patchEntries.map(([k]) => `${k} = ?`).join(', ')
      const patchValues = patchEntries.map(([, v]) => v)

      const setClause = ['status = ?', 'last_seen = ?', 'updated_at = ?']
        .concat(patchSql ? [patchSql] : [])
        .join(', ')

      db.prepare(`UPDATE agents SET ${setClause} WHERE id = ? AND workspace_id = ?`).run(
        'idle',
        now,
        now,
        ...patchValues,
        existing.id,
        workspaceId,
      )

      return NextResponse.json({
        agent: {
          id: existing.id,
          name: existing.name,
          role: existing.role,
          status: 'idle',
          created_at: existing.created_at,
        },
        registered: false,
        message: 'Agent already registered, status and identity updated',
      })
    }

    // Create new agent — legacy columns + 10 new UOS identity columns.
    const config: Record<string, any> = {}
    if (capabilities.length > 0) config.capabilities = capabilities
    if (framework) config.framework = framework

    const result = db
      .prepare(
        `
        INSERT INTO agents (
          name, role, status, config, created_at, updated_at, last_seen, workspace_id,
          department, hierarchy_level, reports_to, responsible_for, not_responsible_for,
          primary_kpis, required_outputs, default_status_format, handoff_targets, platform
        )
        VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        resolvedName,
        role,
        JSON.stringify(config),
        now,
        now,
        now,
        workspaceId,
        uosColumns.department,
        uosColumns.hierarchy_level,
        uosColumns.reports_to,
        uosColumns.responsible_for,
        uosColumns.not_responsible_for,
        uosColumns.primary_kpis,
        uosColumns.required_outputs,
        uosColumns.default_status_format,
        uosColumns.handoff_targets,
        uosColumns.platform,
      )

    const agentId = Number(result.lastInsertRowid)

    db_helpers.logActivity(
      'agent_created',
      'agent',
      agentId,
      resolvedName,
      `Agent self-registered: ${resolvedName} (${role})${framework ? ` via ${framework}` : ''}`,
      {
        name: resolvedName,
        role,
        framework,
        capabilities,
        self_registered: true,
        uos_identity: uosColumns,
      },
      workspaceId,
    )

    logAuditEvent({
      action: 'agent_self_register',
      actor: auth.user.username,
      actor_id: auth.user.id,
      target_type: 'agent',
      target_id: agentId,
      detail: { name: resolvedName, role, framework, self_registered: true, uos: uosColumns },
      ip_address:
        request.headers.get('x-forwarded-for') ||
        request.headers.get('x-real-ip') ||
        'unknown',
    })

    eventBus.broadcast('agent.created', {
      id: agentId,
      name: resolvedName,
      role,
      status: 'idle',
      department: uosColumns.department,
      hierarchy_level: uosColumns.hierarchy_level,
    })

    return NextResponse.json(
      {
        agent: {
          id: agentId,
          name: resolvedName,
          role,
          status: 'idle',
          created_at: now,
          department: uosColumns.department,
          hierarchy_level: uosColumns.hierarchy_level,
          reports_to: uosColumns.reports_to,
          platform: uosColumns.platform,
        },
        registered: true,
        message: 'Agent registered successfully',
      },
      { status: 201 },
    )
  } catch (error: any) {
    if (error.message?.includes('UNIQUE constraint')) {
      // Race condition — another request registered the same name
      return NextResponse.json({ error: 'Agent name already exists' }, { status: 409 })
    }
    logger.error({ err: error }, 'POST /api/agents/register error')
    return NextResponse.json({ error: 'Registration failed' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
