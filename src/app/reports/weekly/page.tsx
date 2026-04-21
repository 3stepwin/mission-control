/**
 * /reports/weekly — UOS Weekly Executive Review.
 *
 * Server component. Same approach as the daily page: call the API route's
 * exported helpers directly so we skip an internal HTTP hop.
 */
import { headers } from 'next/headers'
import { getDatabase } from '@/lib/db'
import {
  buildDepartmentBlock,
  readActionsInWindow,
} from '@/app/api/reports/daily/route'
import type {
  WeeklyDepartmentBlock,
  WeeklyExecutiveSummary,
  WeeklyReport,
  WeeklySparklinePoint,
  WeeklyTotals,
} from '@/app/api/reports/weekly/route'
import {
  UOS_DEPARTMENTS,
  UOS_STATUSES,
  UOS_STATUS_LABEL,
  type UOSStatus,
} from '@/lib/uos'
import { WeekJumpControl } from './week-picker-client'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<{ week_start?: string | string[] }>
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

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

function ymd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function mostRecentMondayYMD(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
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

function buildReport(weekStartYMD: string): WeeklyReport {
  const weekStart = startOfLocalDay(weekStartYMD)
  const weekEndExclusive = addDays(weekStart, 7)
  const weekEndYMD = ymd(addDays(weekStart, 6))
  const weekStartSec = toSeconds(weekStart)
  const weekEndSec = toSeconds(weekEndExclusive)

  const rows = readActionsInWindow(weekStartSec, weekEndSec) as ActionRow[]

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

  let top_performing_department: WeeklyDepartmentBlock['department'] | null = null
  let top_completions = -1
  let most_blocked_department: WeeklyDepartmentBlock['department'] | null = null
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

  const priorStart = toSeconds(addDays(weekStart, -7))
  const priorEnd = weekStartSec
  const priorCountRow = getDatabase()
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

  return {
    week_start: weekStartYMD,
    week_end: weekEndYMD,
    generated_at: new Date().toISOString(),
    departments,
    daily_sparkline,
    executive_summary,
    totals,
  }
}

// ---------------------------------------------------------------------------
// Inline SVG primitives — no chart lib.
// ---------------------------------------------------------------------------

function Sparkline({ points }: { points: WeeklySparklinePoint[] }) {
  const width = 560
  const height = 90
  const pad = 10
  const n = points.length
  const max = Math.max(1, ...points.map((p) => p.total))
  const step = (width - pad * 2) / Math.max(1, n - 1)

  function xy(i: number, v: number): [number, number] {
    const x = pad + step * i
    const y = height - pad - ((height - pad * 2) * v) / max
    return [x, y]
  }

  const totalPath = points
    .map((p, i) => {
      const [x, y] = xy(i, p.total)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  const completedPath = points
    .map((p, i) => {
      const [x, y] = xy(i, p.completed)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-24"
      role="img"
      aria-label="7-day action volume"
    >
      <path d={totalPath} fill="none" stroke="#f0a500" strokeWidth="2" />
      <path d={completedPath} fill="none" stroke="#22c55e" strokeWidth="2" />
      {points.map((p, i) => {
        const [x, y] = xy(i, p.total)
        return (
          <g key={p.date}>
            <circle cx={x} cy={y} r={2.5} fill="#f0a500" />
            <text
              x={x}
              y={height - 1}
              fontSize="8"
              textAnchor="middle"
              fill="#64748b"
            >
              {p.date.slice(5)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function MiniBars({ values }: { values: number[] }) {
  const width = 120
  const height = 36
  const max = Math.max(1, ...values)
  const barW = (width - (values.length - 1) * 2) / values.length
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-28 h-9"
      role="img"
      aria-label="7-day department volume"
    >
      {values.map((v, i) => {
        const h = Math.max(1, (v / max) * (height - 2))
        const x = i * (barW + 2)
        const y = height - h
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={barW}
            height={h}
            fill={v === 0 ? '#334155' : '#f0a500'}
            opacity={v === 0 ? 0.4 : 0.85}
            rx="1"
          />
        )
      })}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

const STATUS_TINT: Record<UOSStatus, string> = {
  queued: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  in_progress: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  blocked: 'bg-red-500/15 text-red-300 border-red-500/30',
  completed: 'bg-green-500/15 text-green-300 border-green-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  needs_review: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  handed_off: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
}

function WeeklyDeptCard({ block }: { block: WeeklyDepartmentBlock }) {
  return (
    <div className="panel">
      <div className="panel-header">
        <div className="flex flex-col">
          <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
            {block.department.toUpperCase()}
          </h3>
          <span className="text-[10px] text-slate-500">{block.chief_title}</span>
        </div>
        <div className="flex flex-col items-end">
          <span className="text-lg font-black text-slate-100">
            {block.total_actions_week}
          </span>
          <span className="text-[10px] text-slate-500">week total</span>
        </div>
      </div>
      <div className="panel-body space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex gap-3">
            <div>
              <div className="text-[10px] font-bold text-green-400 uppercase">
                Completed
              </div>
              <div className="text-xl font-black text-green-300">
                {block.completions}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">
                Agents
              </div>
              <div className="text-xl font-black text-slate-200">
                {block.distinct_agents_count}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-red-400 uppercase">
                Blocked
              </div>
              <div className="text-xl font-black text-red-300">
                {block.status_breakdown.blocked}
              </div>
            </div>
          </div>
          <MiniBars values={block.day_over_day_trend} />
        </div>

        <div className="flex flex-wrap gap-1">
          {UOS_STATUSES.map((s) => {
            const tint = STATUS_TINT[s]
            return (
              <span
                key={s}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tint}`}
              >
                <span>{UOS_STATUS_LABEL[s]}</span>
                <span className="rounded bg-black/30 px-1">
                  {block.status_breakdown[s]}
                </span>
              </span>
            )
          })}
        </div>

        {block.top_3_tasks.length > 0 && (
          <div>
            <div className="text-[10px] font-bold text-slate-400 mb-1">
              TOP TASKS
            </div>
            <ol className="space-y-0.5">
              {block.top_3_tasks.map((t, i) => (
                <li
                  key={`${t.task}-${i}`}
                  className="flex items-baseline gap-2 text-[11px]"
                >
                  <span className="text-slate-500 tabular-nums">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="flex-1 truncate text-slate-300">{t.task}</span>
                  <span className="text-slate-500 tabular-nums">
                    &times;{t.count}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function WeeklyReportPage({ searchParams }: PageProps) {
  await headers()
  const sp = await searchParams
  const raw = typeof sp.week_start === 'string' ? sp.week_start : undefined
  const weekStartYMD = raw && DATE_RE.test(raw) ? raw : mostRecentMondayYMD()
  const report = buildReport(weekStartYMD)

  const deltaPositive = report.executive_summary.week_over_week_delta_total >= 0

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 p-4 md:p-6">
      <div className="mx-auto max-w-7xl space-y-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-slate-100">
              Weekly Executive Review
            </h1>
            <p className="text-sm text-slate-500">
              {report.week_start} &rarr; {report.week_end} &middot; generated{' '}
              {new Date(report.generated_at).toLocaleTimeString()}
            </p>
          </div>
          <WeekJumpControl currentWeekStart={report.week_start} />
        </header>

        {/* Hero executive summary */}
        <section className="panel">
          <div className="panel-body">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="rounded border border-green-500/30 bg-green-500/5 p-3">
                <div className="text-[10px] font-bold uppercase text-green-400">
                  Top department
                </div>
                <div className="text-xl font-black text-green-300">
                  {report.executive_summary.top_performing_department ?? '—'}
                </div>
                <div className="text-[10px] text-slate-500">by completions</div>
              </div>
              <div className="rounded border border-red-500/30 bg-red-500/5 p-3">
                <div className="text-[10px] font-bold uppercase text-red-400">
                  Most blocked
                </div>
                <div className="text-xl font-black text-red-300">
                  {report.executive_summary.most_blocked_department ?? '—'}
                </div>
                <div className="text-[10px] text-slate-500">by blocked count</div>
              </div>
              <div className="rounded border border-slate-700 bg-slate-900/60 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  WoW delta
                </div>
                <div
                  className={`text-xl font-black ${deltaPositive ? 'text-green-300' : 'text-red-300'}`}
                >
                  {deltaPositive ? '+' : ''}
                  {report.executive_summary.week_over_week_delta_total}
                </div>
                <div className="text-[10px] text-slate-500">vs. prior week</div>
              </div>
              <div className="rounded border border-amber-500/30 bg-amber-500/5 p-3">
                <div className="text-[10px] font-bold uppercase text-amber-400">
                  Streak agents
                </div>
                <div className="text-xl font-black text-amber-300">
                  {report.executive_summary.streak_agents.length}
                </div>
                <div className="text-[10px] text-slate-500 truncate">
                  {report.executive_summary.streak_agents.slice(0, 3).join(', ') ||
                    'none all 7 days'}
                </div>
              </div>
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between mb-1">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  Daily sparkline
                </div>
                <div className="flex gap-3 text-[10px]">
                  <span className="text-amber-400">
                    <span className="inline-block w-2 h-2 bg-amber-400 mr-1 align-middle" />
                    total
                  </span>
                  <span className="text-green-400">
                    <span className="inline-block w-2 h-2 bg-green-400 mr-1 align-middle" />
                    completed
                  </span>
                </div>
              </div>
              <Sparkline points={report.daily_sparkline} />
            </div>

            <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-2">
              <div className="rounded bg-slate-900/60 border border-slate-700 p-2">
                <div className="text-[10px] font-bold text-slate-400 uppercase">
                  Total actions
                </div>
                <div className="text-xl font-black text-slate-100">
                  {report.totals.total_actions}
                </div>
              </div>
              <div className="rounded bg-green-500/10 border border-green-500/30 p-2">
                <div className="text-[10px] font-bold text-green-400 uppercase">
                  Completed
                </div>
                <div className="text-xl font-black text-green-300">
                  {report.totals.total_completed}
                </div>
              </div>
              <div className="rounded bg-red-500/10 border border-red-500/30 p-2">
                <div className="text-[10px] font-bold text-red-400 uppercase">
                  Blocked
                </div>
                <div className="text-xl font-black text-red-300">
                  {report.totals.total_blocked}
                </div>
              </div>
              <div className="rounded bg-slate-900/60 border border-slate-700 p-2">
                <div className="text-[10px] font-bold text-slate-400 uppercase">
                  Active agents
                </div>
                <div className="text-xl font-black text-slate-100">
                  {report.totals.active_agents_count}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {report.departments.map((d) => (
            <WeeklyDeptCard key={d.department} block={d} />
          ))}
        </section>
      </div>
    </div>
  )
}
