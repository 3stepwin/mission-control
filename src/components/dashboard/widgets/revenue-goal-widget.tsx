'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface RevenueData {
  allTime: number
  month: number
  today: number
  yesterday: number
  sevenDay: number
  goal: number
  remaining: number
}

function fmt(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`
  return `$${n.toFixed(2)}`
}

export function RevenueGoalWidget({ data: _data }: { data: DashboardData }) {
  const [rev, setRev] = useState<RevenueData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchRevenue = async () => {
    try {
      const res = await fetch('/api/revenue')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await res.json()
      setRev(json)
      setError(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'fetch failed')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchRevenue()
    const id = setInterval(fetchRevenue, 60_000)
    return () => clearInterval(id)
  }, [])

  const pct = rev ? Math.min(100, (rev.allTime / rev.goal) * 100) : 0
  const barColor =
    pct < 50 ? 'bg-red-500' : pct < 80 ? 'bg-amber-500' : 'bg-emerald-500'

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-semibold">Revenue</h3>
        <span className="text-xs text-slate-500">$2,500 goal</span>
      </div>
      <div className="panel-body space-y-3">
        {/* Hero amount */}
        <div className="text-center">
          {loading ? (
            <span className="text-2xl font-bold text-slate-500">...</span>
          ) : error ? (
            <span className="text-sm text-red-400">{error}</span>
          ) : (
            <span
              className="text-7xl font-black tracking-tight"
              style={{ color: '#f0a500', textShadow: '0 0 40px rgba(240,165,0,0.3)' }}
            >
              {fmt(rev!.allTime)}
            </span>
          )}
          <p className="text-xs text-slate-500 mt-1">all-time total</p>
        </div>

        {/* Progress bar */}
        {rev && (
          <>
            <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-700 ${barColor}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-xs text-slate-500 text-right">{pct.toFixed(1)}% of goal</p>

            {/* Sub-row */}
            <div className="grid grid-cols-4 gap-1 pt-1">
              {[
                { label: 'Today', value: rev.today },
                { label: 'Yesterday', value: rev.yesterday },
                { label: '7 Days', value: rev.sevenDay },
                { label: 'Remaining', value: rev.remaining },
              ].map(({ label, value }) => (
                <div key={label} className="flex flex-col items-center bg-slate-900/60 rounded p-1.5">
                  <span className="text-xs font-semibold text-slate-200">{fmt(value)}</span>
                  <span className="text-[10px] text-slate-500">{label}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
