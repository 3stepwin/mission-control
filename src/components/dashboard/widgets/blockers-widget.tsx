'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface Blocker {
  id: number
  name: string
  affects: string
  severity: 'critical' | 'high' | 'medium'
  created_at: number
  resolved_at: number | null
}

export function BlockersWidget({ data: _data }: { data: DashboardData }) {
  const [blockers, setBlockers] = useState<Blocker[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function fetchBlockers() {
      try {
        const res = await fetch('/api/blockers')
        if (res.ok) {
          const data = await res.json()
          setBlockers(data.blockers || [])
        }
      } catch {
        // fallback
      } finally {
        setLoading(false)
      }
    }
    fetchBlockers()
    const id = setInterval(fetchBlockers, 60_000)
    return () => clearInterval(id)
  }, [])

  const severityColor: Record<string, string> = {
    critical: '#ef4444',
    high: '#f59e0b',
    medium: '#6366f1',
  }

  return (
    <div className="panel border-red-500/40">
      <div className="panel-header" style={{ borderBottomColor: 'rgba(239,68,68,0.3)' }}>
        <h3 className="text-sm font-bold" style={{ color: '#ef4444' }}>
          BLOCKERS
        </h3>
        <span className="text-xs font-semibold" style={{ color: '#ef4444' }}>
          {loading ? '...' : `${blockers.length} items`}
        </span>
      </div>
      <div className="panel-body space-y-2">
        {blockers.length === 0 && !loading && (
          <div className="text-xs text-slate-500 p-2">No active blockers</div>
        )}
        {blockers.map((b) => (
          <div
            key={b.id}
            className="flex items-start gap-2 rounded p-2 bg-red-500/5 border border-red-500/20"
          >
            <div
              className="w-2 h-2 rounded-full mt-1.5 shrink-0"
              style={{
                background: severityColor[b.severity] || '#ef4444',
                boxShadow: `0 0 8px ${severityColor[b.severity] || '#ef4444'}80`,
              }}
            />
            <div className="flex-1 min-w-0">
              <span className="text-sm font-semibold text-slate-200">{b.name}</span>
              <p className="text-xs text-slate-500 mt-0.5">{b.affects}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
