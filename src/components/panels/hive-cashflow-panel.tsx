'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useMcLiveStream, liveBadgeLabel } from '@/lib/use-mc-live-stream'

type Tone = 'good' | 'watch' | 'bad' | 'neutral'

interface Metric {
  label: string
  value: string
  tone: Tone
}

interface Stage {
  name: string
  owner: string
  status: Tone
  detail: string
}

interface Clock {
  name: string
  status: string
  schedule: string
  lastRun?: string
  nextRun?: string
  script?: string
}

interface Pipeline {
  id: string
  name: string
  price: string
  status: 'ready' | 'watch'
  mode: string
  proofSurface: string
  dailyTarget: string
  owner: string
  nextAction: string
  metrics: Metric[]
  stages: Stage[]
  blockers: string[]
  clocks: Clock[]
}

interface CashflowState {
  ok: boolean
  generatedAt: string
  services: Array<{ name: string; status: 'online' | 'offline'; detail: string }>
  pipelines: Pipeline[]
  taskboard: Array<{ status: string; owner: string; task: string; artifact: string }>
}

const toneClass: Record<Tone, string> = {
  good: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
  watch: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
  bad: 'border-red-500/25 bg-red-500/10 text-red-300',
  neutral: 'border-border bg-secondary/40 text-muted-foreground',
}

function statusLabel(status: Pipeline['status']) {
  return status === 'ready' ? 'Ready' : 'Needs work'
}

function formatTime(value?: string) {
  if (!value) return 'unknown'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function metricGrid(metrics: Metric[]) {
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-5">
      {metrics.map((metric) => (
        <div key={`${metric.label}-${metric.value}`} className={`rounded-lg border px-3 py-2 ${toneClass[metric.tone]}`}>
          <div className="text-[10px] uppercase tracking-wide opacity-70">{metric.label}</div>
          <div className="mt-1 font-mono-tight text-lg font-semibold">{metric.value}</div>
        </div>
      ))}
    </div>
  )
}

function PipelineCard({ pipeline }: { pipeline: Pipeline }) {
  return (
    <section className="rounded-xl border border-border bg-card/80 p-4 shadow-sm">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-foreground">{pipeline.name}</h2>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${pipeline.status === 'ready' ? toneClass.good : toneClass.watch}`}>
              {statusLabel(pipeline.status)}
            </span>
            <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
              {pipeline.price}
            </span>
          </div>
          <p className="mt-1 max-w-3xl text-xs text-muted-foreground">{pipeline.mode}</p>
        </div>
        <a
          href={pipeline.proofSurface}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
        >
          Proof surface
        </a>
      </div>

      <div className="mt-4">{metricGrid(pipeline.metrics)}</div>

      <div className="mt-4 grid gap-3 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="rounded-lg border border-border bg-background/40 p-3">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Next owner action</div>
          <p className="mt-1 text-sm text-foreground">{pipeline.nextAction}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
            <span>Owner: {pipeline.owner}</span>
            <span>Target: {pipeline.dailyTarget}</span>
          </div>
          {pipeline.blockers.length > 0 && (
            <div className="mt-3 space-y-1">
              {pipeline.blockers.map((blocker) => (
                <div key={blocker} className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-xs text-amber-200">
                  {blocker}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {pipeline.stages.map((stage) => (
            <div key={stage.name} className="rounded-lg border border-border bg-background/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-foreground">{stage.name}</div>
                <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${toneClass[stage.status]}`}>
                  {stage.status}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-primary">{stage.owner}</div>
              <p className="mt-2 text-xs text-muted-foreground">{stage.detail}</p>
            </div>
          ))}
        </div>
      </div>

      <details className="mt-3 rounded-lg border border-border bg-background/30 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
          Automation clocks
        </summary>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {pipeline.clocks.map((clock) => (
            <div key={clock.name} className="rounded-md bg-secondary/30 px-2 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{clock.name}</span>
                <span className="font-mono-tight text-muted-foreground">{clock.status}</span>
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                {clock.schedule} · next {formatTime(clock.nextRun)}
              </div>
              {clock.script && <div className="mt-1 text-[11px] text-primary">{clock.script}</div>}
            </div>
          ))}
        </div>
      </details>
    </section>
  )
}

export function HiveCashflowPanel({ embedded = false }: { embedded?: boolean }) {
  const [state, setState] = useState<CashflowState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/hive-cashflow', { cache: 'no-store' })
      const json = await response.json()
      if (!response.ok || json.ok === false) throw new Error(json.error || `HTTP ${response.status}`)
      setState(json)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'cashflow cockpit unavailable')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    // SSE drives the primary refresh via useMcLiveStream below. A long 60s
    // fallback keeps the panel honest if the stream drops.
    const timer = window.setInterval(load, 60_000)
    return () => window.clearInterval(timer)
  }, [load])

  const streamHandlers = useMemo(
    () => ({
      'cashflow-update': () => load(),
      'outbound-send': () => load(),
      'taskboard-row': () => load(),
    }),
    [load],
  )
  const { status: streamStatus } = useMcLiveStream({ on: streamHandlers })
  const badge = liveBadgeLabel(streamStatus)

  return (
    <div className={embedded ? 'space-y-4' : 'h-full overflow-y-auto bg-background p-5'}>
      <div className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">HIVE owner cockpit</div>
            <h1 className="mt-1 text-2xl font-bold text-foreground">Daily Cashflow Command</h1>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              Two revenue lanes. One truth board. Proof, outreach, replies, checkout, onboarding, and delivery all roll up here.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                badge.tone === 'good'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : badge.tone === 'watch'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : 'border-border text-muted-foreground'
              }`}
              title={`SSE stream: ${streamStatus}`}
            >
              {badge.label}
            </span>
            {state?.services.map((service) => (
              <span key={service.name} className={`rounded-full border px-2.5 py-1 text-xs ${service.status === 'online' ? toneClass.good : toneClass.bad}`}>
                {service.name}: {service.status}
              </span>
            ))}
            {/* Blueprint 7: surface War Room from the cashflow cockpit so the
                owner can reach the live operator channel in one click, not a
                URL typed by hand. */}
            <a
              href="/war-room"
              className="rounded-md border border-orange-500/40 bg-orange-500/10 px-3 py-1.5 text-xs font-semibold text-orange-300 hover:border-orange-400 hover:text-orange-200 transition-colors"
            >
              War Room →
            </a>
            <Button variant="outline" size="sm" onClick={load}>
              Refresh
            </Button>
          </div>
        </div>
      </div>

      {loading && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
          Loading cashflow cockpit...
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
          {error}
        </div>
      )}

      {state && (
        <>
          <div className="grid gap-4">
            {state.pipelines.map((pipeline) => (
              <PipelineCard key={pipeline.id} pipeline={pipeline} />
            ))}
          </div>

          <section className="rounded-xl border border-border bg-card/80 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-foreground">Shared Taskboard Feed</h2>
                <p className="text-xs text-muted-foreground">
                  Latest canonical rows from HIVE taskboard. This stays the API between Claude, Codex, Hermes, and the operators.
                </p>
              </div>
              <span className="font-mono-tight text-[11px] text-muted-foreground">
                {formatTime(state.generatedAt)}
              </span>
            </div>
            <div className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border">
              {state.taskboard.slice(0, embedded ? 8 : 18).map((row, index) => (
                <div key={`${row.status}-${row.owner}-${index}`} className="grid gap-2 bg-background/40 px-3 py-2 text-xs md:grid-cols-[44px_120px_1fr_220px]">
                  <div>{row.status}</div>
                  <div className="font-medium text-foreground">{row.owner}</div>
                  <div className="text-muted-foreground">{row.task}</div>
                  <div className="truncate font-mono-tight text-muted-foreground/70">{row.artifact}</div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
