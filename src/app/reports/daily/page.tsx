/**
 * /reports/daily — one-screen UOS Daily Department Report.
 *
 * Server component. Reads today's (or ?date=YYYY-MM-DD) agent_actions
 * rollup directly from the local DB via the same helpers the API route
 * uses, so there's no internal HTTP round-trip / auth cookie dance.
 * The JSON shape is identical to GET /api/reports/daily for parity.
 */
import { headers } from 'next/headers'
import {
  buildDepartmentBlock,
  readActionsInWindow,
  type DailyDepartmentBlock,
  type DailyReport,
  type DailyTotals,
} from '@/app/api/reports/daily/route'
import {
  UOS_DEPARTMENTS,
  UOS_STATUSES,
  UOS_STATUS_LABEL,
  type UOSStatus,
} from '@/lib/uos'
import { DateJumpControl } from './date-picker-client'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<{ date?: string | string[] }>
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function todayYMD(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function dayBoundsSeconds(ymd: string): { start: number; end: number } {
  const [y, m, d] = ymd.split('-').map(Number)
  const start = new Date(y, m - 1, d, 0, 0, 0, 0)
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0)
  return {
    start: Math.floor(start.getTime() / 1000),
    end: Math.floor(end.getTime() / 1000),
  }
}

function buildReport(dateYMD: string): DailyReport {
  const { start, end } = dayBoundsSeconds(dateYMD)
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
  const totals: DailyTotals = {
    total_actions: rows.length,
    total_completed,
    total_blocked,
    active_agents_count: allAgents.size,
  }
  return {
    date: dateYMD,
    generated_at: new Date().toISOString(),
    departments,
    totals,
  }
}

const STATUS_TINT: Record<UOSStatus, string> = {
  queued: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  in_progress: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  blocked: 'bg-red-500/15 text-red-300 border-red-500/30',
  completed: 'bg-green-500/15 text-green-300 border-green-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  needs_review: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  handed_off: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
}

function StatusChip({ status, count }: { status: UOSStatus; count: number }) {
  const tint = STATUS_TINT[status]
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tint}`}
      title={UOS_STATUS_LABEL[status]}
    >
      <span>{UOS_STATUS_LABEL[status]}</span>
      <span className="rounded bg-black/30 px-1">{count}</span>
    </span>
  )
}

function formatTs(unixSec: number): string {
  const d = new Date(unixSec * 1000)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function DepartmentCard({ block }: { block: DailyDepartmentBlock }) {
  const hasBlockers = block.blockers.length > 0
  return (
    <div
      className={`panel ${hasBlockers ? 'border-red-500/40' : ''}`}
      style={
        hasBlockers
          ? { boxShadow: 'inset 0 0 0 1px rgb(239 68 68 / 0.25)' }
          : undefined
      }
    >
      <div className="panel-header">
        <div className="flex flex-col">
          <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
            {block.department.toUpperCase()}
          </h3>
          <span className="text-[10px] text-slate-500">{block.chief_title}</span>
        </div>
        <div className="flex flex-col items-end">
          <span className="text-lg font-black text-slate-100">
            {block.total_actions_today}
          </span>
          <span className="text-[10px] text-slate-500">actions</span>
        </div>
      </div>
      <div className="panel-body space-y-3">
        <div className="grid grid-cols-3 gap-1.5">
          <div className="rounded bg-green-500/10 border border-green-500/30 p-1.5 text-center">
            <div className="text-lg font-black text-green-300">
              {block.completions}
            </div>
            <div className="text-[9px] font-bold text-green-400/80 uppercase">
              Completed
            </div>
          </div>
          <div className="rounded bg-slate-800/60 border border-slate-700/60 p-1.5 text-center">
            <div className="text-lg font-black text-slate-200">
              {block.distinct_agents_count}
            </div>
            <div className="text-[9px] font-bold text-slate-400/80 uppercase">
              Agents
            </div>
          </div>
          <div
            className={`rounded border p-1.5 text-center ${hasBlockers ? 'bg-red-500/10 border-red-500/30' : 'bg-slate-800/60 border-slate-700/60'}`}
          >
            <div
              className={`text-lg font-black ${hasBlockers ? 'text-red-300' : 'text-slate-200'}`}
            >
              {block.blockers.length}
            </div>
            <div
              className={`text-[9px] font-bold uppercase ${hasBlockers ? 'text-red-400/80' : 'text-slate-400/80'}`}
            >
              Blockers
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-1">
          {UOS_STATUSES.map((s) => (
            <StatusChip key={s} status={s} count={block.status_breakdown[s]} />
          ))}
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

        {hasBlockers && (
          <div className="rounded border border-red-500/30 bg-red-500/5 p-2">
            <div className="text-[10px] font-bold text-red-400 mb-1">
              BLOCKERS &amp; REVIEWS
            </div>
            <ul className="space-y-1.5">
              {block.blockers.map((b, i) => (
                <li
                  key={`${b.task}-${i}`}
                  className="text-[11px] border-l-2 border-red-500/50 pl-2"
                >
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold text-slate-200 truncate flex-1">
                      {b.task}
                    </span>
                    <span className="text-[10px] text-slate-500 shrink-0">
                      {formatTs(b.timestamp)}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {b.agent_name} &middot;{' '}
                    <span className="text-red-300">
                      {UOS_STATUS_LABEL[b.status]}
                    </span>
                  </div>
                  {b.next_step && (
                    <div className="text-[10px] text-slate-400 italic">
                      next: {b.next_step}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}

export default async function DailyReportPage({ searchParams }: PageProps) {
  // Touch headers() so Next.js understands this page must be dynamic per-request.
  await headers()
  const sp = await searchParams
  const raw = typeof sp.date === 'string' ? sp.date : undefined
  const ymd = raw && DATE_RE.test(raw) ? raw : todayYMD()
  const report = buildReport(ymd)

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 p-4 md:p-6">
      <div className="mx-auto max-w-7xl space-y-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-slate-100">
              Daily Department Report
            </h1>
            <p className="text-sm text-slate-500">
              {report.date} &middot; generated{' '}
              {new Date(report.generated_at).toLocaleTimeString()}
            </p>
          </div>
          <DateJumpControl currentDate={report.date} />
        </header>

        <section className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <div className="panel">
            <div className="panel-body py-3">
              <div className="text-[10px] font-bold text-slate-400 uppercase">
                Total actions
              </div>
              <div className="text-2xl font-black text-slate-100">
                {report.totals.total_actions}
              </div>
            </div>
          </div>
          <div className="panel">
            <div className="panel-body py-3">
              <div className="text-[10px] font-bold text-green-400 uppercase">
                Completed
              </div>
              <div className="text-2xl font-black text-green-300">
                {report.totals.total_completed}
              </div>
            </div>
          </div>
          <div className="panel">
            <div className="panel-body py-3">
              <div className="text-[10px] font-bold text-red-400 uppercase">
                Blocked
              </div>
              <div className="text-2xl font-black text-red-300">
                {report.totals.total_blocked}
              </div>
            </div>
          </div>
          <div className="panel">
            <div className="panel-body py-3">
              <div className="text-[10px] font-bold text-slate-400 uppercase">
                Active agents
              </div>
              <div className="text-2xl font-black text-slate-100">
                {report.totals.active_agents_count}
              </div>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {report.departments.map((d) => (
            <DepartmentCard key={d.department} block={d} />
          ))}
        </section>
      </div>
    </div>
  )
}
