/**
 * /api/agent-actions — canonical UOS Agent Activity Log endpoint.
 *
 * Behavior:
 *   POST  — validate body against `agentActivityLogSchema` (17 UOS fields),
 *           write to the local SQLite `agent_actions` table (source of truth),
 *           then best-effort mirror to Supabase if MINI_HIVE_URL + MINI_HIVE_KEY
 *           are set. Mirror failure does NOT fail the local write.
 *   GET   — read the newest rows from the local SQLite table. Falls back to
 *           Supabase ONLY if the local table is empty (legacy data path). No
 *           more 502 on Supabase schema drift — local is authoritative.
 *
 * Source of truth for the schema + the 7-status enum: `src/lib/uos.ts`.
 * Table definition: migration 043_uos_agent_actions in `src/lib/migrations.ts`.
 */
import { NextResponse } from 'next/server'
import { getDatabase } from '@/lib/db'
import { validateBody } from '@/lib/validation'
import { agentActivityLogSchema, stringifyListField, UOS_STATUSES } from '@/lib/uos'

export const dynamic = 'force-dynamic'

// ---------------------------------------------------------------------------
// GET — newest 50 activity logs. Local DB is authoritative.
// ---------------------------------------------------------------------------
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const limit = Math.min(Math.max(Number(searchParams.get('limit') ?? '50'), 1), 500)
  const agent = searchParams.get('agent')?.trim() || null
  const department = searchParams.get('department')?.trim() || null
  const status = searchParams.get('status')?.trim() || null

  try {
    const db = getDatabase()
    const conds: string[] = []
    const params: unknown[] = []
    if (agent) {
      conds.push('agent_name = ?')
      params.push(agent)
    }
    if (department) {
      conds.push('department = ?')
      params.push(department)
    }
    if (status) {
      if (!(UOS_STATUSES as readonly string[]).includes(status)) {
        return NextResponse.json(
          { error: `invalid status; must be one of: ${UOS_STATUSES.join(', ')}` },
          { status: 400 },
        )
      }
      conds.push('status = ?')
      params.push(status)
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const rows = db
      .prepare(
        `SELECT id, timestamp, agent_name, role, department, platform, task, why,
                input_trigger, actions_taken, output_produced, result,
                evidence_artifact, status, kpi_affected, issues, next_step,
                handoff_to, source_session, created_at
         FROM agent_actions
         ${where}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit)

    if (rows.length > 0 || agent || department || status) {
      return NextResponse.json({ source: 'local', rows })
    }

    // Empty local — try legacy Supabase read as a fallback so the widget
    // still shows something during migration. Not an error if it fails.
    const url = process.env.MINI_HIVE_URL
    const key = process.env.MINI_HIVE_KEY
    if (!url || !key) {
      return NextResponse.json({ source: 'local', rows: [] })
    }

    const res = await fetch(
      `${url}/rest/v1/agent_actions?select=*&order=created_at.desc&limit=${limit}`,
      {
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
      },
    )
    if (!res.ok) {
      return NextResponse.json({ source: 'local', rows: [], supabase_warning: res.status })
    }
    const data = await res.json()
    return NextResponse.json({ source: 'supabase-fallback', rows: data })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message ?? 'agent_actions read failed' },
      { status: 500 },
    )
  }
}

// ---------------------------------------------------------------------------
// POST — write local (authoritative) + best-effort Supabase mirror.
// ---------------------------------------------------------------------------
export async function POST(request: Request) {
  const result = await validateBody(request, agentActivityLogSchema)
  if ('error' in result) return result.error
  const body = result.data

  // Normalize timestamp → unix seconds.
  let tsSeconds: number
  if (body.timestamp == null) {
    tsSeconds = Math.floor(Date.now() / 1000)
  } else if (body.timestamp instanceof Date) {
    tsSeconds = Math.floor(body.timestamp.getTime() / 1000)
  } else if (typeof body.timestamp === 'number') {
    tsSeconds = body.timestamp > 1e12 ? Math.floor(body.timestamp / 1000) : Math.floor(body.timestamp)
  } else {
    const parsed = Date.parse(body.timestamp)
    tsSeconds = Number.isNaN(parsed) ? Math.floor(Date.now() / 1000) : Math.floor(parsed / 1000)
  }

  const row = {
    timestamp: tsSeconds,
    agent_name: body.agent_name,
    role: body.role ?? null,
    department: body.department ?? null,
    platform: body.platform ?? null,
    task: body.task,
    why: body.why ?? null,
    input_trigger: body.input_trigger ?? null,
    actions_taken: stringifyListField(body.actions_taken ?? null),
    output_produced: body.output_produced ?? null,
    result: body.result ?? null,
    evidence_artifact: stringifyListField(body.evidence_artifact ?? null),
    status: body.status,
    kpi_affected: stringifyListField(body.kpi_affected ?? null),
    issues: stringifyListField(body.issues ?? null),
    next_step: body.next_step ?? null,
    handoff_to: body.handoff_to ?? null,
    source_session: body.source_session ?? null,
  }

  let localId: number | bigint | null = null
  try {
    const db = getDatabase()
    const stmt = db.prepare(
      `INSERT INTO agent_actions (
         timestamp, agent_name, role, department, platform, task, why,
         input_trigger, actions_taken, output_produced, result,
         evidence_artifact, status, kpi_affected, issues, next_step,
         handoff_to, source_session
       ) VALUES (
         @timestamp, @agent_name, @role, @department, @platform, @task, @why,
         @input_trigger, @actions_taken, @output_produced, @result,
         @evidence_artifact, @status, @kpi_affected, @issues, @next_step,
         @handoff_to, @source_session
       )`,
    )
    const info = stmt.run(row)
    localId = info.lastInsertRowid
  } catch (err: any) {
    return NextResponse.json(
      { error: `local write failed: ${err?.message ?? String(err)}` },
      { status: 500 },
    )
  }

  // Best-effort Supabase mirror. Non-blocking for the caller's success.
  let mirror: { ok: boolean; status?: number; note?: string } = { ok: false, note: 'not_configured' }
  const url = process.env.MINI_HIVE_URL
  const key = process.env.MINI_HIVE_KEY
  if (url && key) {
    try {
      // Mirror using only fields that are known to exist on the legacy Supabase
      // schema (agent, action_type, channel, result, detail, created_at). The
      // canonical row goes into `detail` as JSON so no information is lost.
      const mirrorPayload = {
        agent: body.agent_name,
        action_type: body.task,
        channel: body.platform ?? 'unknown',
        result: body.status,
        detail: JSON.stringify(row),
      }
      const res = await fetch(`${url}/rest/v1/agent_actions`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify(mirrorPayload),
      })
      mirror = { ok: res.ok, status: res.status, note: res.ok ? 'mirrored' : await res.text() }
    } catch (err: any) {
      mirror = { ok: false, note: `mirror_exception: ${err?.message ?? String(err)}` }
    }
  }

  return NextResponse.json(
    {
      ok: true,
      id: typeof localId === 'bigint' ? Number(localId) : localId,
      mirror,
      row,
    },
    { status: 201 },
  )
}
