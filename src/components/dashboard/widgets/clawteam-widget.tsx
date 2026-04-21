'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface Team {
  name: string
  description: string
  members: number
}

export function ClawTeamWidget({ data: _data }: { data: DashboardData }) {
  const [teams, setTeams] = useState<Team[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const fetchTeams = async () => {
      try {
        const res = await fetch('/api/clawteam?action=overview')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json()
        if (Array.isArray(data)) {
          setTeams(data)
        } else if (data.raw) {
          // Parse text output
          const lines = data.raw.split('\n').filter((l: string) => l.includes('│'))
          const parsed = lines.slice(1).map((l: string) => {
            const parts = l.split('│').map((p: string) => p.trim()).filter(Boolean)
            if (parts.length >= 3) {
              return { name: parts[0], description: parts[1], members: parseInt(parts[2]) || 0 }
            }
            return null
          }).filter(Boolean)
          setTeams(parsed as Team[])
        }
        setError(null)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'fetch failed')
      } finally {
        setLoading(false)
      }
    }
    fetchTeams()
    const id = setInterval(fetchTeams, 30_000)
    return () => clearInterval(id)
  }, [])

  const STATUS_COLORS: Record<string, string> = {
    active: '#22c55e',
    idle: '#64748b',
    completed: '#3b82f6',
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-semibold">ClawTeam Swarms</h3>
        <span className="text-xs text-slate-500">
          {loading ? '...' : `${teams.length} teams`}
        </span>
      </div>
      <div className="panel-body">
        {error ? (
          <p className="text-xs text-red-400">{error}</p>
        ) : loading ? (
          <p className="text-xs text-slate-500">Loading...</p>
        ) : teams.length === 0 ? (
          <p className="text-xs text-slate-500">No active swarms</p>
        ) : (
          <div className="space-y-2">
            {teams.map((team) => (
              <div
                key={team.name}
                className="flex items-center justify-between rounded p-2 bg-slate-900/60 border border-slate-800/50"
              >
                <div className="flex-1 min-w-0">
                  <span className="text-xs font-semibold text-slate-200">{team.name}</span>
                  <p className="text-[10px] text-slate-500 truncate">{team.description}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400">{team.members} agents</span>
                  <div
                    className="w-2 h-2 rounded-full"
                    style={{ background: team.members > 0 ? STATUS_COLORS.active : STATUS_COLORS.idle }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
