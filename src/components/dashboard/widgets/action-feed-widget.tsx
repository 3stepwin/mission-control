'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface AgentAction {
  id: string
  agent: string
  action_type: string
  channel: string
  result: string
  detail: string
  created_at: string
}

function timeAgo(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

const RESULT_STYLES: Record<string, string> = {
  success: 'text-emerald-400',
  error: 'text-red-400',
  skipped: 'text-slate-400',
  pending: 'text-amber-400',
}

export function ActionFeedWidget({ data: _data }: { data: DashboardData }) {
  const [actions, setActions] = useState<AgentAction[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchActions = async () => {
    try {
      const res = await fetch('/api/agent-actions')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      if (Array.isArray(data)) {
        setActions(data)
        setError(null)
      } else if (data.error) {
        setError(data.error)
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'fetch failed')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchActions()
    const id = setInterval(fetchActions, 30_000)
    return () => clearInterval(id)
  }, [])

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-semibold">Agent Actions</h3>
        <span className="text-xs text-slate-500">
          {loading ? '...' : `${actions.length} recent`}
        </span>
      </div>
      <div className="panel-body">
        {error ? (
          <p className="text-xs text-red-400">{error}</p>
        ) : loading ? (
          <p className="text-xs text-slate-500">Loading...</p>
        ) : actions.length === 0 ? (
          <p className="text-xs text-slate-500">No actions recorded yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-500 border-b border-slate-800">
                  <th className="pb-1.5 text-left font-medium">Time</th>
                  <th className="pb-1.5 text-left font-medium">Agent</th>
                  <th className="pb-1.5 text-left font-medium">Action</th>
                  <th className="pb-1.5 text-left font-medium">Result</th>
                  <th className="pb-1.5 text-left font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {actions.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-1.5 pr-2 text-slate-500 whitespace-nowrap">
                      {timeAgo(a.created_at)}
                    </td>
                    <td className="py-1.5 pr-2 font-semibold text-slate-200 whitespace-nowrap">
                      {a.agent}
                    </td>
                    <td className="py-1.5 pr-2 text-slate-400 whitespace-nowrap">
                      {a.action_type}
                    </td>
                    <td className={`py-1.5 pr-2 font-medium whitespace-nowrap ${RESULT_STYLES[a.result] || 'text-slate-400'}`}>
                      {a.result}
                    </td>
                    <td className="py-1.5 text-slate-500 truncate max-w-[200px]">
                      {a.detail || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
