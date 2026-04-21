'use client'

// Register this widget in the dashboard registry — left unwired to avoid
// merge collisions with parallel widget work.
//
// To wire it in later:
//   1. Add an entry to WIDGET_CATALOG in src/lib/dashboard-widgets.ts.
//   2. Import HierarchyWidget in src/components/dashboard/widget-grid.tsx
//      and map its id to this component in WIDGET_COMPONENTS.

import { useEffect, useState } from 'react'
import {
  UOS_DEPARTMENTS,
  UOS_CHIEF_TITLES,
  type UOSDepartment,
  type UOSHierarchyLevel,
  type HierarchyNodeVM,
} from '@/lib/uos'

interface AgentRowVM {
  name: string
  role: string
  department: string | null
  hierarchy_level: UOSHierarchyLevel | null
  reports_to: string | null
  platform: string | null
}

interface HierarchyResponse {
  root: HierarchyNodeVM[]
  levels: Record<UOSHierarchyLevel, AgentRowVM[]>
  unknown: AgentRowVM[]
}

function AgentChip({ agent }: { agent: AgentRowVM | HierarchyNodeVM }) {
  const name = 'name' in agent ? agent.name : ''
  const role = 'role' in agent ? agent.role : ''
  return (
    <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1">
      <div className="text-[11px] font-bold text-slate-200 truncate">
        {name || 'unnamed'}
      </div>
      {role && (
        <div className="text-[10px] text-slate-500 truncate">{role}</div>
      )}
    </div>
  )
}

function groupBy<T, K extends string>(
  rows: T[],
  keyFn: (row: T) => K | null | undefined,
): Record<string, T[]> {
  const out: Record<string, T[]> = {}
  for (const row of rows) {
    const k = keyFn(row) || '__unassigned__'
    if (!out[k]) out[k] = []
    out[k].push(row)
  }
  return out
}

export function HierarchyWidget() {
  const [data, setData] = useState<HierarchyResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function fetchHierarchy() {
      try {
        const res = await fetch('/api/hierarchy')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = (await res.json()) as HierarchyResponse
        if (!cancelled) {
          setData(json)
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
    fetchHierarchy()
    return () => {
      cancelled = true
    }
  }, [])

  const owner = data?.root.find((n) => n.level === 'Owner')
  const governor = data?.root.find((n) => n.level === 'Governor')

  const chiefs = data?.levels.Chief ?? []
  const leads = data?.levels.Lead ?? []
  const workers = data?.levels.Worker ?? []
  const unknown = data?.unknown ?? []

  // Group Leads + Workers by their reports_to so rows 4 and 5 visually nest
  // under the correct parent chip above them.
  const leadsByParent = groupBy(leads, (l) => l.reports_to ?? null)
  const workersByParent = groupBy(workers, (w) => w.reports_to ?? null)

  return (
    <div className="panel">
      <div className="panel-header">
        <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
          UOS HIERARCHY
        </h3>
        <span className="text-xs font-semibold text-slate-400">
          {loading
            ? '...'
            : data
              ? `Chiefs (${chiefs.length}) \u00B7 Leads (${leads.length}) \u00B7 Workers (${workers.length})`
              : 'unavailable'}
        </span>
      </div>
      <div className="panel-body">
        {error && !data && (
          <div className="mb-3 p-2 rounded bg-red-500/10 border border-red-500/30 text-xs text-red-300">
            {error}
          </div>
        )}

        {loading && !data && (
          <div className="text-xs text-slate-500">Loading hierarchy...</div>
        )}

        {data && (
          <div className="space-y-4">
            {/* Row 1 — Owner */}
            <div className="flex justify-center">
              {owner && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5">
                  <div className="text-[10px] font-bold text-amber-300 uppercase tracking-wide">
                    Level 0 {'\u00B7'} Owner
                  </div>
                  <div className="text-sm font-bold text-slate-100">
                    {owner.name}
                  </div>
                  <div className="text-[10px] text-slate-400">{owner.role}</div>
                </div>
              )}
            </div>

            {/* Row 2 — Governor */}
            <div className="flex justify-center">
              {governor && (
                <div className="rounded border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5">
                  <div className="text-[10px] font-bold text-indigo-300 uppercase tracking-wide">
                    Level 1 {'\u00B7'} Governor
                  </div>
                  <div className="text-sm font-bold text-slate-100">
                    {governor.name}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {governor.role}
                  </div>
                </div>
              )}
            </div>

            {/* Row 3 — Six department columns of Chiefs + nested Leads/Workers */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-2">
              {UOS_DEPARTMENTS.map((dept: UOSDepartment) => {
                const deptChiefs = chiefs.filter(
                  (c) => (c.department ?? '').toLowerCase() === dept.toLowerCase(),
                )
                const chiefNames = deptChiefs.map((c) => c.name)

                // Leads whose reports_to matches a chief in this column.
                const deptLeads = chiefNames.flatMap(
                  (n) => leadsByParent[n] ?? [],
                )
                // Workers whose reports_to matches any lead in this column,
                // OR directly a chief in this column (edge case).
                const leadNames = deptLeads.map((l) => l.name)
                const deptWorkers = [
                  ...leadNames.flatMap((n) => workersByParent[n] ?? []),
                  ...chiefNames.flatMap((n) => workersByParent[n] ?? []),
                ]

                return (
                  <div
                    key={dept}
                    className="rounded border border-slate-800 bg-slate-950/40 p-2 flex flex-col gap-2"
                  >
                    <div className="text-[10px] font-bold text-slate-300 uppercase tracking-wide truncate">
                      {UOS_CHIEF_TITLES[dept]}
                    </div>

                    {/* Chiefs */}
                    <div className="space-y-1">
                      {deptChiefs.length === 0 ? (
                        <div className="text-[10px] text-slate-600 italic">
                          no chief
                        </div>
                      ) : (
                        deptChiefs.map((c) => (
                          <AgentChip key={`chief-${c.name}`} agent={c} />
                        ))
                      )}
                    </div>

                    {/* Leads */}
                    {deptLeads.length > 0 && (
                      <div>
                        <div className="text-[9px] font-bold text-slate-500 uppercase mb-1">
                          Leads
                        </div>
                        <div className="space-y-1">
                          {deptLeads.map((l) => (
                            <AgentChip key={`lead-${l.name}`} agent={l} />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Workers */}
                    {deptWorkers.length > 0 && (
                      <div>
                        <div className="text-[9px] font-bold text-slate-500 uppercase mb-1">
                          Workers
                        </div>
                        <div className="space-y-1">
                          {deptWorkers.map((w) => (
                            <AgentChip key={`worker-${w.name}`} agent={w} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}

              {/* Unassigned column */}
              <div className="rounded border border-dashed border-slate-700 bg-slate-950/40 p-2 flex flex-col gap-2">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">
                  Unassigned ({unknown.length})
                </div>
                {unknown.length === 0 ? (
                  <div className="text-[10px] text-slate-600 italic">
                    none
                  </div>
                ) : (
                  <div className="space-y-1">
                    {unknown.map((a, i) => (
                      <AgentChip
                        key={`unknown-${a.name}-${i}`}
                        agent={a}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Orphaned Leads / Workers whose reports_to didn't match any
                chip above. Surface them so data-quality issues are visible. */}
            {(() => {
              const chiefNames = new Set(chiefs.map((c) => c.name))
              const leadNames = new Set(leads.map((l) => l.name))
              const orphanLeads = leads.filter(
                (l) => !l.reports_to || !chiefNames.has(l.reports_to),
              )
              const orphanWorkers = workers.filter(
                (w) =>
                  !w.reports_to ||
                  (!leadNames.has(w.reports_to) &&
                    !chiefNames.has(w.reports_to)),
              )
              if (orphanLeads.length === 0 && orphanWorkers.length === 0) {
                return null
              }
              return (
                <div className="rounded border border-slate-800 bg-slate-950/60 p-2">
                  <div className="text-[10px] font-bold text-slate-400 uppercase mb-1">
                    Orphans {'\u00B7'} missing / unknown reports_to
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-1">
                    {[...orphanLeads, ...orphanWorkers].map((a, i) => (
                      <AgentChip key={`orphan-${a.name}-${i}`} agent={a} />
                    ))}
                  </div>
                </div>
              )
            })()}
          </div>
        )}
      </div>
    </div>
  )
}

export default HierarchyWidget
