'use client'

/**
 * Department Lanes Widget — one vertical "lane" card per UOS department.
 *
 * Renders a horizontal row of six lanes (Product, Proof, Content, Distribution,
 * Recon, Community) plus an optional Unassigned tail lane. Each lane surfaces
 * the canonical chief, total action count, a compact status breakdown, the
 * most recent agents, and the last activity timestamp. Polls /api/departments
 * every 30s.
 *
 * Not yet wired into the dashboard registry — see the note below for the exact
 * entry to add when ready.
 *
 * To wire it in later:
 *   1. In `src/components/dashboard/widget-grid.tsx`, add:
 *        import { DepartmentLanesWidget } from './widgets/department-lanes-widget'
 *      then map the id in WIDGET_COMPONENTS:
 *        'department-lanes': DepartmentLanesWidget,
 *   2. In `src/lib/dashboard-widgets.ts`, append to WIDGET_CATALOG:
 *        {
 *          id: 'department-lanes',
 *          label: 'Department Lanes',
 *          description: 'UOS department roll-up — chiefs, status mix, recent agents',
 *          category: 'metrics',
 *          modes: ['local', 'full'],
 *          defaultSize: 'full',
 *          component: 'DepartmentLanesWidget',
 *        },
 */

import { useEffect, useState } from 'react'
import {
  UOS_STATUSES,
  UOS_STATUS_LABEL,
  type UOSStatus,
  type UOSDepartment,
} from '@/lib/uos'

type DepartmentLaneName = UOSDepartment | 'Unassigned'

interface DepartmentLane {
  department: DepartmentLaneName
  chief_title: string | null
  owns: string | null
  total_actions: number
  status_breakdown: Record<UOSStatus, number>
  recent_agents: string[]
  last_activity_at: string | null
}

interface DepartmentsResponse {
  departments: DepartmentLane[]
}

function timeAgo(iso: string | null): string {
  if (!iso) return 'no activity'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return 'no activity'
  const diff = Date.now() - then
  if (diff < 0) return 'just now'
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo ago`
  return `${Math.floor(months / 12)}y ago`
}

/**
 * Pull the emoji from the UOS status label (e.g. "\uD83D\uDD04 IN FLIGHT"
 * → "\uD83D\uDD04"). Falls back to a dot so the 'queued' label still renders.
 */
function statusEmoji(status: UOSStatus): string {
  const label = UOS_STATUS_LABEL[status]
  const first = label.split(' ')[0] ?? ''
  // If the first token is still all ASCII letters, it's "QUEUED" — give it a
  // neutral marker so every chip has a leading glyph.
  if (/^[A-Z_]+$/.test(first)) return '\u25CB'
  return first
}

function statusShortLabel(status: UOSStatus): string {
  // Take the word portion of the label, trimming the emoji if present.
  const label = UOS_STATUS_LABEL[status]
  const parts = label.split(' ')
  if (parts.length > 1) return parts.slice(1).join(' ')
  return parts[0] ?? status
}

function laneAccent(name: DepartmentLaneName): string {
  switch (name) {
    case 'Product':
      return '#f0a500'
    case 'Proof':
      return '#22c55e'
    case 'Content':
      return '#6366f1'
    case 'Distribution':
      return '#0ea5e9'
    case 'Recon':
      return '#a855f7'
    case 'Community':
      return '#ec4899'
    case 'Unassigned':
    default:
      return '#64748b'
  }
}

function StatusChip({
  status,
  count,
}: {
  status: UOSStatus
  count: number
}) {
  const muted = count === 0
  return (
    <div
      className={
        'flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ' +
        (muted
          ? 'border-slate-800 bg-slate-950/40 text-slate-600'
          : 'border-slate-700/60 bg-slate-900/60 text-slate-200')
      }
      title={`${statusShortLabel(status)} \u00B7 ${count}`}
    >
      <span aria-hidden="true">{statusEmoji(status)}</span>
      <span className="tabular-nums font-semibold">{count}</span>
    </div>
  )
}

function LaneCard({ lane }: { lane: DepartmentLane }) {
  const accent = laneAccent(lane.department)
  return (
    <div
      className="rounded border border-slate-800 bg-slate-950/40 p-2 flex flex-col gap-2 min-w-0"
      style={{ borderTop: `2px solid ${accent}` }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div
            className="text-[11px] font-bold uppercase tracking-wide truncate"
            style={{ color: accent }}
          >
            {lane.department}
          </div>
          <div className="text-[10px] text-slate-500 truncate">
            {lane.chief_title ?? 'No chief assigned'}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-lg font-black leading-none text-slate-100 tabular-nums">
            {lane.total_actions}
          </div>
          <div className="text-[9px] uppercase tracking-wide text-slate-500">
            actions
          </div>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-1">
        {UOS_STATUSES.map((s) => (
          <StatusChip
            key={s}
            status={s}
            count={lane.status_breakdown[s] ?? 0}
          />
        ))}
      </div>

      {lane.recent_agents.length > 0 && (
        <div>
          <div className="text-[9px] font-bold text-slate-500 uppercase mb-1">
            Recent 24h
          </div>
          <div className="flex flex-wrap gap-1">
            {lane.recent_agents.slice(0, 5).map((agent) => (
              <span
                key={agent}
                className="rounded border border-slate-700/60 bg-slate-900/60 px-1.5 py-0.5 text-[10px] text-slate-300 truncate max-w-[110px]"
                title={agent}
              >
                {agent}
              </span>
            ))}
            {lane.recent_agents.length > 5 && (
              <span className="text-[10px] text-slate-500">
                +{lane.recent_agents.length - 5}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="mt-auto pt-1 border-t border-slate-800/80 text-[10px] text-slate-500">
        {timeAgo(lane.last_activity_at)}
      </div>
    </div>
  )
}

export function DepartmentLanesWidget() {
  const [lanes, setLanes] = useState<DepartmentLane[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function fetchDepartments() {
      try {
        const res = await fetch('/api/departments')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = (await res.json()) as DepartmentsResponse
        if (!cancelled) {
          setLanes(json.departments)
          setError(null)
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'fetch failed')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    fetchDepartments()
    const id = setInterval(fetchDepartments, 30_000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [])

  const totalActions = lanes
    ? lanes.reduce((acc, lane) => acc + lane.total_actions, 0)
    : 0

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
          DEPARTMENT LANES
        </h3>
        <span className="text-xs font-semibold text-slate-400">
          {loading
            ? '...'
            : lanes
              ? `${lanes.length} lanes \u00B7 ${totalActions} actions`
              : 'unavailable'}
        </span>
      </div>
      <div className="panel-body">
        {error && !lanes && (
          <div className="mb-3 p-2 rounded bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            {error}
          </div>
        )}

        {loading && !lanes && (
          <div className="text-xs text-slate-500">Loading departments...</div>
        )}

        {lanes && lanes.length === 0 && (
          <div className="text-xs text-slate-500">No department data yet.</div>
        )}

        {lanes && lanes.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2">
            {lanes.map((lane) => (
              <LaneCard key={lane.department} lane={lane} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default DepartmentLanesWidget
