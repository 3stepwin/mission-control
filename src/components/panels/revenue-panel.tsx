'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

interface RevenueData {
  allTime: number
  month: number
  today: number
  yesterday: number
  sevenDay: number
  goal: number
  remaining: number
  note?: string
}

function fmt(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`
  return `$${n.toFixed(2)}`
}

/**
 * Revenue panel — owner cockpit view of Stripe charges vs. $2,500 monthly goal.
 * Wraps the existing /api/revenue endpoint (same shape as the dashboard widget)
 * so the blueprint's "Revenue" nav entry has a real destination.
 */
export function RevenuePanel() {
  const [rev, setRev] = useState<RevenueData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/revenue', { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as RevenueData
      setRev(json)
      setError(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'revenue unavailable')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const id = setInterval(load, 60_000)
    return () => clearInterval(id)
  }, [load])

  const pct = rev ? Math.min(100, (rev.allTime / rev.goal) * 100) : 0
  const barColor = pct < 50 ? 'bg-red-500' : pct < 80 ? 'bg-amber-500' : 'bg-emerald-500'

  return (
    <div className="h-full overflow-y-auto bg-background p-5 space-y-4">
      <div className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">HIVE owner cockpit</div>
            <h1 className="mt-1 text-2xl font-bold text-foreground">Revenue</h1>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              Live Stripe totals across all HIVE OS products. Goal is the nearest cash milestone.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
        </div>
      </div>

      {loading && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">Loading revenue…</div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">{error}</div>
      )}

      {rev && (
        <>
          <section className="rounded-xl border border-border bg-card/80 p-6">
            <div className="flex flex-col items-center text-center">
              <span
                className="text-7xl font-black tracking-tight"
                style={{ color: '#f0a500', textShadow: '0 0 40px rgba(240,165,0,0.3)' }}
              >
                {fmt(rev.allTime)}
              </span>
              <p className="text-xs text-muted-foreground mt-1">all-time total · goal {fmt(rev.goal)}</p>
            </div>
            <div className="mt-4 w-full h-2 rounded-full bg-secondary overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-700 ${barColor}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            {rev.note && (
              <div className="mt-3 text-[11px] text-amber-300">{rev.note}</div>
            )}
          </section>

          <section className="grid gap-3 md:grid-cols-4">
            <Stat label="Today" value={fmt(rev.today)} />
            <Stat label="Yesterday" value={fmt(rev.yesterday)} />
            <Stat label="7-day" value={fmt(rev.sevenDay)} />
            <Stat label="Month" value={fmt(rev.month)} />
          </section>

          <section className="rounded-xl border border-border bg-card/80 p-4">
            <div className="text-sm text-muted-foreground">
              Remaining to goal: <span className="font-mono text-foreground">{fmt(rev.remaining)}</span>
            </div>
          </section>
        </>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-card/60 p-4">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono-tight text-xl font-semibold text-foreground">{value}</div>
    </div>
  )
}
