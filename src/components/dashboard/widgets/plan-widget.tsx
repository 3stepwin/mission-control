'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface Lane {
  name: string
  weight: string
  sends_today: number | null
  replies_today: number | null
  positive_replies_today: number | null
  calls_booked_today: number | null
  cash_collected_today: number | null
  proof_assets_today: number | null
  threshold: string
  daily_target_sends: string | null
}

interface Cumulative {
  sends: number
  replies: number
  positive_replies: number
  calls_booked: number
  cash_collected: number
  proof_assets: number
}

interface Sprint {
  name: string
  start_date: string
  end_date: string
  day_number: number
  total_days: number
  lanes: Lane[]
  cumulative: Cumulative
  threshold_summary: string
  log: string[]
  checklist_today: Array<{ done: boolean; text: string }>
  source_path: string
  parsed_at: string
}

interface PlanResponse {
  sprint: Sprint
}

function fmtUsd(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`
  return `$${n.toFixed(0)}`
}

function laneAccent(weight: string): string {
  return weight === 'primary' ? '#f0a500' : '#6366f1'
}

export function PlanWidget({ data: _data }: { data: DashboardData }) {
  const [sprint, setSprint] = useState<Sprint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function fetchPlan() {
      try {
        const res = await fetch('/api/plan')
        if (!res.ok) {
          const msg = await res.text()
          throw new Error(`HTTP ${res.status}: ${msg.slice(0, 200)}`)
        }
        const data = (await res.json()) as PlanResponse
        setSprint(data.sprint)
        setError(null)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'fetch failed')
      } finally {
        setLoading(false)
      }
    }
    fetchPlan()
    const id = setInterval(fetchPlan, 30_000)
    return () => clearInterval(id)
  }, [])

  const dayPct = sprint
    ? Math.min(100, Math.round((sprint.day_number / sprint.total_days) * 100))
    : 0

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
          LAUNCH PLAN
        </h3>
        <span className="text-xs font-semibold" style={{ color: '#f0a500' }}>
          {loading
            ? '...'
            : sprint
              ? `Day ${sprint.day_number} of ${sprint.total_days}`
              : 'unavailable'}
        </span>
      </div>
      <div className="panel-body">
        {error && !sprint && (
          <div className="mb-3 p-2 rounded bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            {error}
          </div>
        )}

        {sprint && (
          <>
            {/* Sprint window + day progress */}
            <div className="mb-3">
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-400">{sprint.name}</span>
                <span className="text-slate-500">
                  {sprint.start_date}
                  {' \u2192 '}
                  {sprint.end_date}
                </span>
              </div>
              <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${dayPct}%`,
                    background: 'linear-gradient(90deg, #22c55e, #f0a500)',
                  }}
                />
              </div>
            </div>

            {/* Threshold / cumulative cash */}
            <div className="mb-3 p-2 rounded bg-amber-500/5 border border-amber-500/20">
              <div className="text-xs text-slate-400">Sprint threshold</div>
              <div className="text-xs font-semibold text-slate-200 mt-0.5">
                {sprint.threshold_summary || 'threshold not parsed'}
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span
                  className="text-2xl font-black tracking-tight"
                  style={{ color: '#22c55e' }}
                >
                  {fmtUsd(sprint.cumulative.cash_collected)}
                </span>
                <span className="text-[10px] text-slate-500">cash collected today</span>
              </div>
              <div className="mt-1 grid grid-cols-4 gap-1">
                {[
                  { k: 'sends', v: sprint.cumulative.sends },
                  { k: 'replies', v: sprint.cumulative.replies },
                  { k: 'calls', v: sprint.cumulative.calls_booked },
                  { k: 'proof', v: sprint.cumulative.proof_assets },
                ].map(({ k, v }) => (
                  <div
                    key={k}
                    className="flex flex-col items-center bg-slate-900/60 rounded p-1"
                  >
                    <span className="text-xs font-semibold text-slate-200">{v}</span>
                    <span className="text-[10px] text-slate-500">{k}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Per-lane progress */}
            <div className="space-y-3 mb-3">
              {sprint.lanes.map((lane) => {
                const accent = laneAccent(lane.weight)
                const sends = lane.sends_today ?? 0
                const replies = lane.replies_today ?? 0
                const positives = lane.positive_replies_today ?? 0
                const calls = lane.calls_booked_today ?? 0
                const cash = lane.cash_collected_today ?? 0
                // Use sends vs threshold (10 max as a soft cap) for the bar.
                const barPct = Math.min(100, Math.round((sends / 10) * 100))
                return (
                  <div key={lane.name}>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5">
                        <div
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ background: accent }}
                        />
                        <span className="text-xs font-bold text-slate-300">
                          {lane.name}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500">
                        {lane.threshold || lane.daily_target_sends || ''}
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden mb-1">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${barPct}%`, background: accent }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] text-slate-500">
                      <span>
                        {sends} sends {'\u00B7'} {replies} replies {'\u00B7'}{' '}
                        {positives} pos
                      </span>
                      <span>
                        {calls} calls {'\u00B7'} {fmtUsd(cash)}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Last 3 log entries */}
            {sprint.log.length > 0 && (
              <div className="mb-2">
                <div className="text-[10px] font-bold text-slate-400 mb-1">
                  RECENT LOG
                </div>
                <div className="space-y-0.5">
                  {sprint.log.slice(-3).map((entry, i) => (
                    <div key={i} className="text-[11px] text-slate-400 truncate">
                      {'\u2022'} {entry}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Today's checklist (first 4, for quick glance) */}
            {sprint.checklist_today.length > 0 && (
              <div>
                <div className="text-[10px] font-bold text-slate-400 mb-1">
                  TODAY
                </div>
                <div className="space-y-0.5">
                  {sprint.checklist_today.slice(0, 4).map((it, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-1.5 text-[11px]"
                    >
                      <span
                        style={{
                          color: it.done ? '#22c55e' : '#64748b',
                          fontSize: '10px',
                        }}
                      >
                        {it.done ? '\u2705' : '\u25CB'}
                      </span>
                      <span
                        className={
                          it.done
                            ? 'text-slate-500 line-through truncate'
                            : 'text-slate-300 truncate'
                        }
                      >
                        {it.text}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
