'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

type AgentStatus = 'active' | 'blocked' | 'standby' | 'draft'

interface Agent {
  name: string
  role: string
  status: AgentStatus
}

const BLOCKED_AGENTS = new Set(['Bill', 'Outreach', 'Skills Builder'])
const DRAFT_AGENTS = new Set(['Larry Bot'])

const ALL_AGENTS: { name: string; role: string }[] = [
  { name: 'Bill', role: 'CRO' },
  { name: 'Outreach', role: 'Sales' },
  { name: 'Skills Builder', role: 'Product' },
  { name: 'Larry Bot', role: 'TikTok' },
  { name: 'Brian', role: 'CEO' },
  { name: 'Steve', role: 'CTO' },
  { name: 'Mark', role: 'CMO' },
  { name: 'CS', role: 'Customer Success' },
  { name: 'FB Community', role: 'Content' },
  { name: 'FB Recon', role: 'Intel' },
  { name: 'Health Monitor', role: 'Ops' },
  { name: 'Lex', role: 'Research' },
  { name: 'QA', role: 'Quality' },
  { name: 'Recon', role: 'Intel' },
  { name: 'VA', role: 'Admin' },
  { name: 'Viz', role: 'Visual' },
  { name: 'Web Recon', role: 'Intel' },
  { name: 'Workflow Conversion', role: 'Product' },
  { name: 'YT', role: 'YouTube' },
  { name: 'Archivist', role: 'Memory' },
  { name: 'Routing Logger', role: 'Ops' },
  { name: 'ClawTeam Swarm', role: 'Research' },
  { name: 'Demo', role: 'Video' },
  { name: 'Pin', role: 'Pinterest' },
  { name: 'SEO', role: 'Growth' },
]

const STATUS_ORDER: Record<AgentStatus, number> = {
  blocked: 0,
  draft: 1,
  standby: 2,
  active: 3,
}

const STATUS_STYLES: Record<AgentStatus, string> = {
  active: 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30',
  blocked: 'bg-red-500/20 text-red-400 border border-red-500/30',
  standby: 'bg-slate-500/20 text-slate-400 border border-slate-500/30',
  draft: 'bg-amber-500/20 text-amber-400 border border-amber-500/30',
}

export function AgentFleetWidget({ data: _data }: { data: DashboardData }) {
  const [agents, setAgents] = useState<Agent[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const fetchAndCompute = async () => {
      const recentAgents = new Set<string>()
      const staleAgents = new Set<string>()

      try {
        const res = await fetch('/api/agent-actions')
        if (res.ok) {
          const actions = await res.json()
          if (Array.isArray(actions)) {
            const now = Date.now()
            const h24 = 24 * 60 * 60 * 1000
            const h48 = 48 * 60 * 60 * 1000
            for (const a of actions) {
              const age = now - new Date(a.created_at).getTime()
              if (a.result === 'success' && age < h24) {
                recentAgents.add(a.agent)
              } else if (age > h48) {
                staleAgents.add(a.agent)
              }
            }
          }
        }
      } catch { /* use defaults */ }

      const computed: Agent[] = ALL_AGENTS.map((a) => {
        let status: AgentStatus
        if (BLOCKED_AGENTS.has(a.name)) {
          status = 'blocked'
        } else if (DRAFT_AGENTS.has(a.name)) {
          status = 'draft'
        } else if (recentAgents.has(a.name)) {
          status = 'active'
        } else if (staleAgents.has(a.name)) {
          status = 'standby'
        } else {
          status = 'active' // default for agents not in action log
        }
        return { ...a, status }
      })

      computed.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
      setAgents(computed)
      setLoading(false)
    }

    fetchAndCompute()
    const id = setInterval(fetchAndCompute, 60_000)
    return () => clearInterval(id)
  }, [])

  const counts = agents.reduce(
    (acc, a) => {
      acc[a.status] = (acc[a.status] ?? 0) + 1
      return acc
    },
    {} as Record<AgentStatus, number>,
  )

  return (
    <div className="panel">
      <div className="panel-header flex items-center justify-between">
        <h3 className="text-sm font-semibold">Agent Fleet</h3>
        <div className="flex gap-2 text-[10px]">
          <span className="text-emerald-400">{counts.active ?? 0} active</span>
          <span className="text-red-400">{counts.blocked ?? 0} blocked</span>
          <span className="text-slate-400">{counts.standby ?? 0} standby</span>
          <span className="text-amber-400">{counts.draft ?? 0} draft</span>
        </div>
      </div>
      <div className="panel-body">
        {loading ? (
          <p className="text-xs text-slate-500">Loading fleet status...</p>
        ) : (
          <div className="grid grid-cols-5 gap-1.5">
            {agents.map((agent) => (
              <div
                key={agent.name}
                className="flex flex-col gap-0.5 rounded p-1.5 bg-slate-900/60 border border-slate-800/50"
              >
                <span className="text-[11px] font-semibold text-slate-200 truncate leading-tight">
                  {agent.name}
                </span>
                <span className="text-[9px] text-slate-500 truncate leading-tight">
                  {agent.role}
                </span>
                <span
                  className={`text-[9px] px-1 py-0.5 rounded-full text-center mt-0.5 font-medium ${STATUS_STYLES[agent.status]}`}
                >
                  {agent.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
