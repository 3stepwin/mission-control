'use client'

import type { DashboardData } from '../widget-primitives'

interface RoutingTier {
  tier: string
  model: string
  agents: number
  avgLatency: string
  description: string
  badge: string
  badgeStyle: string
  star?: boolean
}

const TIERS: RoutingTier[] = [
  {
    tier: 'T0',
    model: 'llama3.2:3b',
    agents: 16,
    avgLatency: '1.3s',
    description: 'Simple tasks',
    badge: 'T0',
    badgeStyle: 'bg-slate-700/80 text-slate-300 border border-slate-600/50',
  },
  {
    tier: 'T1',
    model: 'qwen2.5-coder:7b',
    agents: 8,
    avgLatency: '24s',
    description: 'Code / structured',
    badge: 'T1',
    badgeStyle: 'bg-blue-900/60 text-blue-300 border border-blue-700/50',
  },
  {
    tier: 'T2',
    model: 'deepseek-r1:14b',
    agents: 2,
    avgLatency: '49s',
    description: 'Reasoning',
    badge: 'T2',
    badgeStyle: 'bg-purple-900/60 text-purple-300 border border-purple-700/50',
  },
  {
    tier: 'T3',
    model: 'claude-sonnet-4-6',
    agents: 1,
    avgLatency: '—',
    description: 'CEO only',
    badge: 'T3',
    badgeStyle: 'bg-amber-900/60 text-amber-300 border border-amber-600/50',
    star: true,
  },
]

export function ModelRoutingWidget({ data: _data }: { data: DashboardData }) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-semibold">Routing Policy</h3>
        <span className="text-xs text-slate-500">v3</span>
      </div>
      <div className="panel-body">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-slate-500 border-b border-slate-800">
              <th className="pb-1.5 text-left font-medium">Tier</th>
              <th className="pb-1.5 text-left font-medium">Model</th>
              <th className="pb-1.5 text-right font-medium">Agents</th>
              <th className="pb-1.5 text-right font-medium">Avg</th>
              <th className="pb-1.5 text-left font-medium pl-3">Use</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {TIERS.map((t) => (
              <tr key={t.tier} className="hover:bg-slate-800/30 transition-colors">
                <td className="py-2 pr-2">
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold ${t.badgeStyle}`}
                  >
                    {t.badge}
                  </span>
                </td>
                <td className="py-2 pr-2">
                  <code className="text-slate-300 font-mono text-[10px]">{t.model}</code>
                </td>
                <td className="py-2 text-right text-slate-400">{t.agents}</td>
                <td className="py-2 text-right text-slate-400 font-mono">{t.avgLatency}</td>
                <td className="py-2 pl-3 text-slate-400">
                  {t.description}
                  {t.star && (
                    <span className="ml-1 text-amber-400">⭐</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[9px] text-slate-600 mt-2 pt-2 border-t border-slate-800">
          T2 re-score pending · 25 agents total
        </p>
      </div>
    </div>
  )
}
