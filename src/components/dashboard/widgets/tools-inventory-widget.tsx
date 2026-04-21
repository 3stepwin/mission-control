'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface ToolStats {
  shared_skills: number
  local_skills: number
  supabase_skills: number
  supabase_listed: number
  cultengine_prompts: number
  home_services: number
  crons: number
}

export function ToolsInventoryWidget({ data: _data }: { data: DashboardData }) {
  const [stats, setStats] = useState<ToolStats | null>(null)

  useEffect(() => {
    async function fetchStats() {
      try {
        const res = await fetch('/api/pipeline')
        if (res.ok) {
          const data = await res.json()
          setStats({
            shared_skills: 72,
            local_skills: 1864,
            supabase_skills: data.skills_total || 0,
            supabase_listed: data.skills_qa_passed || 0,
            cultengine_prompts: 9989,
            home_services: data.home_services || 0,
            crons: 12,
          })
        }
      } catch {
        // fallback
      }
    }
    fetchStats()
    const id = setInterval(fetchStats, 120_000)
    return () => clearInterval(id)
  }, [])

  if (!stats) return <div className="panel"><div className="panel-body text-xs text-slate-500">Loading...</div></div>

  const rows = [
    { label: 'Store Skills (total)', value: stats.supabase_skills.toLocaleString(), color: '#f0a500' },
    { label: 'Store Skills (listed)', value: stats.supabase_listed.toLocaleString(), color: '#22c55e' },
    { label: 'Home Services', value: stats.home_services.toLocaleString(), color: '#3b82f6' },
    { label: 'Local Converted', value: stats.local_skills.toLocaleString(), color: '#6366f1' },
    { label: 'Deployed to Agents', value: stats.shared_skills.toLocaleString(), color: '#14b8a6' },
    { label: 'CultEngine Prompts', value: stats.cultengine_prompts.toLocaleString(), color: '#ec4899' },
    { label: 'Active Crons', value: stats.crons.toLocaleString(), color: '#f59e0b' },
  ]

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-bold text-slate-200">INVENTORY</h3>
        <span className="text-xs text-slate-500">{stats.supabase_skills.toLocaleString()} total</span>
      </div>
      <div className="panel-body space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between py-0.5">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 rounded-full" style={{ background: r.color }} />
              <span className="text-xs text-slate-400">{r.label}</span>
            </div>
            <span className="text-xs font-bold text-slate-200">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
