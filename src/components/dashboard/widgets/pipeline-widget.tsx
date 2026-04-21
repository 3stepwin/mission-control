'use client'

import { useEffect, useState } from 'react'
import type { DashboardData } from '../widget-primitives'

interface PipelineData {
  skills_qa_passed: number
  skills_total: number
  wave4_leads: number
  wave4_target: number
  workflows_converted: number
  workflows_total: number
  actions_today: number
  dispute_status: string
  dispute_due_ts: number
  larry_bot_launch: string
}

function daysUntil(ts: number): number {
  return Math.max(0, Math.ceil((ts * 1000 - Date.now()) / (1000 * 60 * 60 * 24)))
}

function daysUntilDate(dateStr: string): number {
  return Math.max(0, Math.ceil((new Date(dateStr).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
}

function ProgressBar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mt-1">
      <div
        className="h-full rounded-full transition-all duration-700"
        style={{ width: `${pct}%`, background: color }}
      />
    </div>
  )
}

export function PipelineWidget({ data: _data }: { data: DashboardData }) {
  const [pipe, setPipe] = useState<PipelineData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const fetchPipeline = async () => {
      try {
        const res = await fetch('/api/pipeline')
        if (res.ok) setPipe(await res.json())
      } catch { /* ignore */ }
      finally { setLoading(false) }
    }
    fetchPipeline()
    const id = setInterval(fetchPipeline, 300_000)
    return () => clearInterval(id)
  }, [])

  if (loading) {
    return (
      <div className="panel">
        <div className="panel-header"><h3 className="text-sm font-semibold">Pipeline</h3></div>
        <div className="panel-body"><p className="text-xs text-slate-500">Loading...</p></div>
      </div>
    )
  }

  if (!pipe) {
    return (
      <div className="panel">
        <div className="panel-header"><h3 className="text-sm font-semibold">Pipeline</h3></div>
        <div className="panel-body"><p className="text-xs text-red-400">Failed to load</p></div>
      </div>
    )
  }

  const items = [
    {
      label: 'Skills QA',
      value: `${pipe.skills_qa_passed} / ${pipe.skills_total} passed`,
      pct: { value: pipe.skills_qa_passed, max: pipe.skills_total },
      color: pipe.skills_qa_passed === 0 ? '#ef4444' : '#f59e0b',
    },
    {
      label: 'Wave 4 Leads',
      value: `${pipe.wave4_leads} / ${pipe.wave4_target} sourced`,
      pct: { value: pipe.wave4_leads, max: pipe.wave4_target },
      color: pipe.wave4_leads === 0 ? '#ef4444' : '#f59e0b',
    },
    {
      label: 'n8n Converter',
      value: `${pipe.workflows_converted} / ${pipe.workflows_total.toLocaleString()}`,
      pct: { value: pipe.workflows_converted, max: pipe.workflows_total },
      color: '#f59e0b',
    },
    {
      label: 'Actions Today',
      value: `${pipe.actions_today} successful`,
      pct: null,
      color: pipe.actions_today > 0 ? '#22c55e' : '#64748b',
    },
    {
      label: 'Stripe Dispute',
      value: `Under review — ${daysUntil(pipe.dispute_due_ts)}d left`,
      pct: null,
      color: '#ef4444',
    },
    {
      label: 'Larry Bot Launch',
      value: `${daysUntilDate(pipe.larry_bot_launch)} days`,
      pct: null,
      color: '#f59e0b',
    },
  ]

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-semibold">Pipeline</h3>
        <span className="text-xs text-slate-500">{items.length} tracked</span>
      </div>
      <div className="panel-body space-y-2">
        {items.map((item) => (
          <div
            key={item.label}
            className="rounded p-2 bg-slate-900/60 border border-slate-800/50"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">{item.label}</span>
              <span className="text-xs font-bold" style={{ color: item.color }}>
                {item.value}
              </span>
            </div>
            {item.pct && (
              <ProgressBar value={item.pct.value} max={item.pct.max} color={item.color} />
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
