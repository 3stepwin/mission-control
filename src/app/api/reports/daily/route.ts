/**
 * /api/reports/daily — UOS Daily Department Report.
 *
 * GET ?date=YYYY-MM-DD (optional; defaults to today in the SERVER's local
 * time zone). Note: this is NOT timezone-aware per-user; if the server is
 * deployed anywhere other than America/New_York (Garfield is FL) the day
 * boundary will drift by whatever offset the server uses. Keep deploys on
 * a FL-local machine or override with explicit ?date= to avoid surprises.
 *
 * Returns a per-department rollup of the `agent_actions` table for the
 * given day: totals, 7-status breakdown, top tasks, distinct agent count,
 * blockers (most recent blocked / needs_review rows), and completions.
 */
import { NextResponse } from 'next/server'
import { getDatabase } from '@/lib/db'
import {
  UOS_DEPARTMENTS,
  UOS_STATUSES,
  UOS_CHIEF_TITLES,
  type UOSDepartment,
  type UOSStatus,
} from '@/lib/uos'

export const dynamic = 'force-dynamic'

// ---------------------------------------------------------------------------
// Public shapes — exported so the page can import them without `any`.
// ---------------------------------------------------------------------------

export interface DailyBlockerRow {
  task: string
  agent_name: string
  next_step: string | null
  issues: string | null
  status: UOSStatus
  timestamp: number
}

export interface DailyDepartmentBlock {
  department: UOSDepartment
  chief_title: string
  total_actions_today: number
  status_breakdown: Record<UOSStatus, number>
  top_3_tasks: Array<{ task: string; count: number }>
  distinct_agents_count: number
  blockers: DailyBlockerRow[]
  completions: number
}

export interface DailyTotals {
  total_actions: number
  total_completed: number
  total_blocked: number
  active_agents_count: number
}

export interface DailyReport {
  date: string
  generated_at: string
  departments: DailyDepartmentBlock[]
  totals: DailyTotals
}

// ---------------------------------------------------------------------------
// Internal row type — everything we read from `agent_actions`.
// ---------------------------------------------------------------------------

interface ActionRow {
  id: number
  timestamp: number
  agent_name: string
  department: string | null
  task: string
  status: string
  next_step: string | null
  issues: string | null
}

// ---------------------------------------------------------------------------
// Date helpers — unix-second boundaries of a YYYY-MM-DD in server local tz.
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function todayYMD(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Start + end (exclusive) unix-second boundaries of a YYYY-MM-DD in server local tz. */
function dayBoundsSeconds(ymd: string): { start: number; end: number } {
  const [y, m, d] = ymd.split('-').map(Number)
  // Local midnight → local next midnight (server's TZ).
  const start = new Date(y, m - 1, d, 0, 0, 0, 0)
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0)
  return {
    start: Math.floor(start.getTime() / 1000),
    end: Math.floor(end.getTime() / 1000),
  }
}

// ---------------------------------------------------------------------------
// Aggregation helpers — shared with the weekly route via local recomputation.
// ---------------------------------------------------------------------------

function emptyStatusBreakdown(): Record<UOSStatus, number> {
  const out = {} as Record<UOSStatus, number>
  for (const s of UOS_STATUSES) out[s] = 0
  return out
}

export function buildDepartmentBlock(
  department: UOSDepartment,
  rows: ActionRow[],
): DailyDepartmentBlock {
  const deptRows = rows.filter((r) => r.department === department)
  const status_breakdown = emptyStatusBreakdown()
  const taskCounts = new Map<string, number>()
  const agents = new Set<string>()
  let completions = 0

  for (const r of deptRows) {
    if ((UOS_STATUSES as readonly string[]).includes(r.status)) {
      status_breakdown[r.status as UOSStatus] += 1
    }
    if (r.status === 'completed') completions += 1
    agents.add(r.agent_name)
    taskCounts.set(r.task, (taskCounts.get(r.task) ?? 0) + 1)
  }

  const top_3_tasks = [...taskCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([task, count]) => ({ task, count }))

  const blockers: DailyBlockerRow[] = deptRows
    .filter((r) => r.status === 'blocked' || r.status === 'needs_review')
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 5)
    .map((r) => ({
      task: r.task,
      agent_name: r.agent_name,
      next_step: r.next_step,
      issues: r.issues,
      status: r.status as UOSStatus,
      timestamp: r.timestamp,
    }))

  return {
    department,
    chief_title: UOS_CHIEF_TITLES[department],
    total_actions_today: deptRows.length,
    status_breakdown,
    top_3_tasks,
    distinct_agents_count: agents.size,
    blockers,
    completions,
  }
}

export function readActionsInWindow(start: number, end: number): ActionRow[] {
  const db = getDatabase()
  return db
    .prepare(
      `SELECT id, timestamp, agent_name, department, task, status, next_step, issues
         FROM agent_actions
         WHERE timestamp >= ? AND timestamp < ?
         ORDER BY timestamp DESC, id DESC`,
    )
    .all(start, end) as ActionRow[]
}

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const dateParam = searchParams.get('date')?.trim() || ''
    const ymd = dateParam && DATE_RE.test(dateParam) ? dateParam : todayYMD()
    if (dateParam && !DATE_RE.test(dateParam)) {
      return NextResponse.json(
        { error: 'invalid date; expected YYYY-MM-DD' },
        { status: 400 },
      )
    }

    const { start, end } = dayBoundsSeconds(ymd)
    const rows = readActionsInWindow(start, end)

    const departments: DailyDepartmentBlock[] = UOS_DEPARTMENTS.map((d) =>
      buildDepartmentBlock(d, rows),
    )

    const allAgents = new Set<string>()
    let total_completed = 0
    let total_blocked = 0
    for (const r of rows) {
      allAgents.add(r.agent_name)
      if (r.status === 'completed') total_completed += 1
      if (r.status === 'blocked') total_blocked += 1
    }

    const report: DailyReport = {
      date: ymd,
      generated_at: new Date().toISOString(),
      departments,
      totals: {
        total_actions: rows.length,
        total_completed,
        total_blocked,
        active_agents_count: allAgents.size,
      },
    }

    return NextResponse.json({ report })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'daily report failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
