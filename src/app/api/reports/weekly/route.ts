/**
 * /api/reports/weekly — UOS Weekly Executive Review.
 *
 * GET ?week_start=YYYY-MM-DD (optional; defaults to the most recent Monday
 * in the SERVER's local time zone — same caveat as the daily route). The
 * week is a 7-day window Mon..Sun inclusive.
 *
 * Returns per-department 7-day rollups + a day_over_day_trend array, an
 * org-wide daily sparkline, and an executive summary (top performer,
 * most-blocked, streak agents, week-over-week delta).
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
import {
  buildDepartmentBlock,
  readActionsInWindow,
  type DailyBlockerRow,
} from '../daily/route'

export const dynamic = 'force-dynamic'

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

export interface WeeklyDepartmentBlock {
  department: UOSDepartment
  chief_title: string
  total_actions_week: number
  status_breakdown: Record<UOSStatus, number>
  top_3_tasks: Array<{ task: string; count: number }>
  distinct_agents_count: number
  blockers: DailyBlockerRow[]
  completions: number
  day_over_day_trend: number[] // length 7, Mon..Sun
}

export interface WeeklySparklinePoint {
  date: string
  total: number
  completed: number
  blocked: number
}

export interface WeeklyExecutiveSummary {
  top_performing_department: UOSDepartment | null
  most_blocked_department: UOSDepartment | null
  streak_agents: string[]
  week_over_week_delta_total: number
}

export interface WeeklyTotals {
  total_actions: number
  total_completed: number
  total_blocked: number
  active_agents_count: number
}

export interface WeeklyReport {
  week_start: string
  week_end: string
  generated_at: string
  departments: WeeklyDepartmentBlock[]
  daily_sparkline: WeeklySparklinePoint[]
  executive_summary: WeeklyExecutiveSummary
  totals: WeeklyTotals
}

// ---------------------------------------------------------------------------
// Internal row type (mirrors daily route)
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
// Date helpers
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function ymd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Most recent Monday at local midnight, server tz. */
function mostRecentMondayYMD(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  // getDay: Sun=0, Mon=1 .. Sat=6
  const dow = d.getDay()
  const diff = dow === 0 ? 6 : dow - 1
  d.setDate(d.getDate() - diff)
  return ymd(d)
}

function startOfLocalDay(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d, 0, 0, 0, 0)
}

function addDays(d: Date, n: number): Date {
  const c = new Date(d.getTime())
  c.setDate(c.getDate() + n)
  return c
}

function toSeconds(d: Date): number {
  return Math.floor(d.getTime() / 1000)
}

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const raw = searchParams.get('week_start')?.trim() || ''
    if (raw && !DATE_RE.test(raw)) {
      return NextResponse.json(
        { error: 'invalid week_start; expected YYYY-MM-DD' },
        { status: 400 },
      )
    }
    const weekStartYMD = raw || mostRecentMondayYMD()

    const weekStart = startOfLocalDay(weekStartYMD)
    const weekEndExclusive = addDays(weekStart, 7)
    const weekEndYMD = ymd(addDays(weekStart, 6))

    const weekStartSec = toSeconds(weekStart)
    const weekEndSec = toSeconds(weekEndExclusive)

    const rows = readActionsInWindow(weekStartSec, weekEndSec) as ActionRow[]

    // --- per-day sparkline for the org ----------------------------------
    const daily_sparkline: WeeklySparklinePoint[] = []
    const perDayRows: ActionRow[][] = []
    for (let i = 0; i < 7; i++) {
      const dayStart = addDays(weekStart, i)
      const dayEnd = addDays(weekStart, i + 1)
      const startS = toSeconds(dayStart)
      const endS = toSeconds(dayEnd)
      const dayRows = rows.filter((r) => r.timestamp >= startS && r.timestamp < endS)
      perDayRows.push(dayRows)
      let completed = 0
      let blocked = 0
      for (const r of dayRows) {
        if (r.status === 'completed') completed += 1
        if (r.status === 'blocked') blocked += 1
      }
      daily_sparkline.push({
        date: ymd(dayStart),
        total: dayRows.length,
        completed,
        blocked,
      })
    }

    // --- per-department weekly rollup -----------------------------------
    const departments: WeeklyDepartmentBlock[] = UOS_DEPARTMENTS.map((d) => {
      const base = buildDepartmentBlock(d, rows)
      const day_over_day_trend = perDayRows.map(
        (dayRows) => dayRows.filter((r) => r.department === d).length,
      )
      return {
        department: base.department,
        chief_title: base.chief_title,
        total_actions_week: base.total_actions_today,
        status_breakdown: base.status_breakdown,
        top_3_tasks: base.top_3_tasks,
        distinct_agents_count: base.distinct_agents_count,
        blockers: base.blockers,
        completions: base.completions,
        day_over_day_trend,
      }
    })

    // --- totals ---------------------------------------------------------
    const allAgents = new Set<string>()
    let total_completed = 0
    let total_blocked = 0
    for (const r of rows) {
      allAgents.add(r.agent_name)
      if (r.status === 'completed') total_completed += 1
      if (r.status === 'blocked') total_blocked += 1
    }
    const totals: WeeklyTotals = {
      total_actions: rows.length,
      total_completed,
      total_blocked,
      active_agents_count: allAgents.size,
    }

    // --- executive summary ---------------------------------------------
    let top_performing_department: UOSDepartment | null = null
    let top_completions = -1
    let most_blocked_department: UOSDepartment | null = null
    let most_blocked_count = -1
    for (const d of departments) {
      if (d.completions > top_completions) {
        top_completions = d.completions
        top_performing_department = d.department
      }
      const blockedCount = d.status_breakdown.blocked
      if (blockedCount > most_blocked_count) {
        most_blocked_count = blockedCount
        most_blocked_department = d.department
      }
    }
    if (top_completions === 0) top_performing_department = null
    if (most_blocked_count === 0) most_blocked_department = null

    // Streak agents: logged >=1 action every day of the 7-day window.
    const agentDayMap = new Map<string, Set<number>>()
    for (let i = 0; i < 7; i++) {
      for (const r of perDayRows[i]) {
        if (!agentDayMap.has(r.agent_name)) agentDayMap.set(r.agent_name, new Set())
        agentDayMap.get(r.agent_name)!.add(i)
      }
    }
    const streak_agents: string[] = []
    for (const [agent, days] of agentDayMap) {
      if (days.size === 7) streak_agents.push(agent)
    }
    streak_agents.sort()

    // Week-over-week delta: this week total minus prior week total.
    const priorStart = toSeconds(addDays(weekStart, -7))
    const priorEnd = weekStartSec
    const priorDb = getDatabase()
    const priorCountRow = priorDb
      .prepare(
        `SELECT COUNT(*) AS c FROM agent_actions WHERE timestamp >= ? AND timestamp < ?`,
      )
      .get(priorStart, priorEnd) as { c: number } | undefined
    const priorCount = priorCountRow?.c ?? 0
    const week_over_week_delta_total = rows.length - priorCount

    const executive_summary: WeeklyExecutiveSummary = {
      top_performing_department,
      most_blocked_department,
      streak_agents,
      week_over_week_delta_total,
    }

    const report: WeeklyReport = {
      week_start: weekStartYMD,
      week_end: weekEndYMD,
      generated_at: new Date().toISOString(),
      departments,
      daily_sparkline,
      executive_summary,
      totals,
    }

    // Silence unused-import complaints from tsc when UOS_STATUSES is only
    // used indirectly via the daily route helpers (keeps the type map honest).
    void UOS_STATUSES
    void UOS_CHIEF_TITLES

    return NextResponse.json({ report })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'weekly report failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
