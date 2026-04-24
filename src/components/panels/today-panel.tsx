'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useNavigateToPanel } from '@/lib/navigation'
import { HiveCashflowPanel } from '@/components/panels/hive-cashflow-panel'
import { getAgentAvatar } from '@/lib/war-room-avatars'
import { useMcLiveStream, liveBadgeLabel } from '@/lib/use-mc-live-stream'

interface TaskboardRow {
  status: string
  owner: string
  task: string
  artifact: string
  timestamp?: string
}

interface TaskboardResponse {
  rows: TaskboardRow[]
  updatedAt: string
}

interface RevenueResponse {
  allTime: number
  month: number
  today: number
  yesterday: number
  sevenDay: number
  goal: number
  remaining: number
  note?: string
}

interface PipelineSummary {
  id: string
  name: string
  price: string
  status: 'ready' | 'watch'
  nextAction: string
  blockers: string[]
  metrics: Array<{ label: string; value: string; tone: string }>
  proofSurface: string
}

interface CashflowResponse {
  ok: boolean
  pipelines: PipelineSummary[]
  taskboard: TaskboardRow[]
}

const MRR_TARGET = 10_000

/**
 * Today panel — the owner's single focus surface.
 *
 * Order from top:
 * 1. MRR progress strip (Stripe-backed with graceful degrade)
 * 2. 5 Outcomes Today (send / reply / prove / book / collect)
 * 3. What's Blocked — top 3 blockers from taskboard
 * 4. Latest 5 Directives / Messages (💬 rows, colored per-agent)
 * 5. Active Pipelines summary (realtor + roofer)
 * 6. Embedded cashflow cockpit below the fold
 */
export function TodayPanel() {
  const [taskboardRows, setTaskboardRows] = useState<TaskboardRow[]>([])
  const [revenue, setRevenue] = useState<RevenueResponse | null>(null)
  const [cashflow, setCashflow] = useState<CashflowResponse | null>(null)
  const navigate = useNavigateToPanel()

  const loadTaskboard = useCallback(async () => {
    try {
      const res = await fetch('/api/war-room/taskboard', { cache: 'no-store' })
      if (!res.ok) return
      const json = (await res.json()) as TaskboardResponse
      setTaskboardRows(json.rows || [])
    } catch {
      // Best-effort. Keep last snapshot.
    }
  }, [])

  const loadRevenue = useCallback(async () => {
    try {
      const res = await fetch('/api/revenue', { cache: 'no-store' })
      if (!res.ok) return
      const json = (await res.json()) as RevenueResponse
      setRevenue(json)
    } catch {
      // Leave revenue null; strip will show "not configured" state.
    }
  }, [])

  const loadCashflow = useCallback(async () => {
    try {
      const res = await fetch('/api/hive-cashflow', { cache: 'no-store' })
      if (!res.ok) return
      const json = (await res.json()) as CashflowResponse
      if (json.ok !== false) setCashflow(json)
    } catch {
      // Cashflow cockpit below will render its own errors; don't block.
    }
  }, [])

  useEffect(() => {
    loadTaskboard()
    loadRevenue()
    loadCashflow()
    // SSE delivers the refresh triggers via useMcLiveStream below. Keep a
    // slow 60s fallback so the panel self-heals if the stream drops or the
    // browser pauses the connection in a background tab.
    const id = setInterval(() => {
      loadTaskboard()
      loadCashflow()
      // Revenue stays on the slow tick — Stripe is intentionally excluded
      // from the live stream (key offline, graceful-degrade path in place).
      loadRevenue()
    }, 60_000)
    return () => clearInterval(id)
  }, [loadTaskboard, loadRevenue, loadCashflow])

  // Live refresh triggers. Each handler debounces to 500ms inside the hook
  // so a taskboard burst or heartbeat storm only refetches once.
  const streamHandlers = useMemo(
    () => ({
      'taskboard-row': () => loadTaskboard(),
      'cashflow-update': () => {
        loadCashflow()
        loadTaskboard()
      },
      'outbound-send': () => loadCashflow(),
      'agent-update': () => loadCashflow(),
      'sessions-update': () => loadCashflow(),
    }),
    [loadTaskboard, loadCashflow],
  )
  const { status: streamStatus } = useMcLiveStream({ on: streamHandlers })
  const badge = liveBadgeLabel(streamStatus)

  const today = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })

  // --- Derivations ---------------------------------------------------------

  const stripeConfigured = revenue !== null && !revenue.note
  const mrrCurrent = revenue?.month ?? 0
  const mrrDelta = (revenue?.today ?? 0) - (revenue?.yesterday ?? 0)
  const mrrPct = Math.min(100, Math.round((mrrCurrent / MRR_TARGET) * 100))

  // Parse counts from pipelines for outcome tallies.
  const rooferPipeline = cashflow?.pipelines?.find((p) => p.id === 'roofer')
  const realtorPipeline = cashflow?.pipelines?.find((p) => p.id === 'realtor')

  const extractMetricNumber = (p: PipelineSummary | undefined, label: string): number => {
    if (!p) return 0
    const m = p.metrics.find((x) => x.label.toLowerCase() === label.toLowerCase())
    if (!m) return 0
    const n = parseInt(m.value, 10)
    return Number.isNaN(n) ? 0 : n
  }

  const sendToday = extractMetricNumber(rooferPipeline, 'Sent today')
  const repliesWaiting = extractMetricNumber(rooferPipeline, 'Replies')
  // Proofs = realtor room clips + roofer proof-ready. Best available signal
  // without a dedicated endpoint.
  const realtorRoomClipsRaw = realtorPipeline?.metrics.find((m) => m.label === 'Room clips')?.value || '0/0'
  const realtorClips = parseInt(realtorRoomClipsRaw.split('/')[0] || '0', 10) || 0
  const roofProofReady = extractMetricNumber(rooferPipeline, 'Proof ready')
  const proofsToday = realtorClips + roofProofReady

  // Book = (no calendar endpoint) best available: realtor pipeline status
  // "ready" counts as booked-ready demo; otherwise 0. Intentionally
  // conservative — we'd rather show 0 than fake a number.
  const bookToday = realtorPipeline?.status === 'ready' ? 1 : 0

  // Collect = today's successful Stripe charges (revenue.today > 0 ? 1 sale
  // indicator). The API returns today's revenue $; show count as "$X" so
  // the outcome card remains honest.
  const collectToday = revenue?.today ?? 0

  // Blockers — top 3 from taskboard where status is ⏸ or 🔴 or task contains "BLOCKER".
  const blockerRows = taskboardRows
    .filter((r) => r.status === '⏸' || r.status === '🔴' || /blocker/i.test(r.task))
    .slice(0, 3)

  // Latest 5 💬 directives
  const directiveRows = taskboardRows
    .filter((r) => r.status === '💬')
    .slice(0, 5)

  // --- Render --------------------------------------------------------------

  return (
    <div className="h-full overflow-y-auto bg-background p-5 space-y-4">
      {/* Header */}
      <div className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">HIVE owner cockpit</div>
            <h1 className="mt-1 text-2xl font-bold text-foreground">Today — {today}</h1>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              One surface. $10K MRR target. Send / reply / prove / book / collect.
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
            <Button variant="outline" size="sm" onClick={() => navigate('war-room')}>
              Open War Room
            </Button>
            <Button variant="outline" size="sm" onClick={() => navigate('tasks')}>
              Task Board
            </Button>
          </div>
        </div>
      </div>

      {/* 1. MRR Progress Strip */}
      <section className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">MRR progress</div>
            <h2 className="mt-1 text-lg font-semibold text-foreground">
              {stripeConfigured
                ? `$${mrrCurrent.toLocaleString()} / $${MRR_TARGET.toLocaleString()}`
                : 'Stripe not configured'}
            </h2>
          </div>
          <div className="text-right">
            {stripeConfigured ? (
              <>
                <div className="font-mono-tight text-lg font-semibold text-foreground">{mrrPct}%</div>
                <div className={`text-xs ${mrrDelta >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                  {mrrDelta >= 0 ? '+' : ''}
                  ${mrrDelta.toFixed(2)} vs yesterday
                </div>
              </>
            ) : (
              <a
                href="/settings"
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:border-amber-400 hover:text-amber-200 transition-colors"
              >
                ⚠ Configure Stripe key →
              </a>
            )}
          </div>
        </div>
        {stripeConfigured ? (
          <div className="mt-3">
            <div className="h-2 w-full overflow-hidden rounded-full bg-secondary/40">
              <div
                className="h-full bg-emerald-500/70 transition-all"
                style={{ width: `${mrrPct}%` }}
              />
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
              <span>Today: ${revenue?.today?.toFixed(2) ?? '0.00'}</span>
              <span>7-day: ${revenue?.sevenDay?.toFixed(2) ?? '0.00'}</span>
              <span>Remaining: ${(MRR_TARGET - mrrCurrent).toLocaleString()}</span>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            {revenue?.note || 'STRIPE_SECRET_KEY not set — revenue feed idle.'}
          </p>
        )}
      </section>

      {/* 2. 5 Outcomes Today */}
      <section className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">Outcomes today</div>
            <h2 className="mt-1 text-sm font-semibold text-foreground">Send · Reply · Prove · Book · Collect</h2>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-5">
          <OutcomeCard label="Send" value={String(sendToday)} hint="cold sends today" tone={sendToday > 0 ? 'good' : 'bad'} />
          <OutcomeCard label="Reply" value={String(repliesWaiting)} hint="awaiting reply" tone={repliesWaiting > 0 ? 'watch' : 'neutral'} />
          <OutcomeCard label="Prove" value={String(proofsToday)} hint="proof assets ready" tone={proofsToday > 0 ? 'good' : 'bad'} />
          <OutcomeCard label="Book" value={String(bookToday)} hint="demo-ready flagship" tone={bookToday > 0 ? 'good' : 'watch'} />
          <OutcomeCard
            label="Collect"
            value={stripeConfigured ? `$${collectToday.toFixed(0)}` : '—'}
            hint={stripeConfigured ? 'revenue today' : 'stripe offline'}
            tone={collectToday > 0 ? 'good' : stripeConfigured ? 'bad' : 'neutral'}
          />
        </div>
      </section>

      {/* 3. What's Blocked */}
      <section className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">What's blocked</div>
            <h2 className="mt-1 text-sm font-semibold text-foreground">Top {blockerRows.length} blockers</h2>
          </div>
          {blockerRows.length === 0 && (
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
              Clear
            </span>
          )}
        </div>
        <div className="mt-3 space-y-1.5">
          {blockerRows.length === 0 ? (
            <p className="text-xs text-muted-foreground">No ⏸ / 🔴 / BLOCKER rows on the taskboard right now.</p>
          ) : (
            blockerRows.map((row, i) => {
              const avatar = getAgentAvatar(row.owner)
              return (
                <div
                  key={`blocker-${i}`}
                  className={`rounded-md border-l-2 bg-red-500/5 border-red-500/50 px-3 py-2 text-xs`}
                >
                  <div className="flex items-center gap-2">
                    <span>{row.status}</span>
                    <span className={`font-medium ${avatar.nameClass}`}>
                      {avatar.icon} {row.owner}
                    </span>
                    {row.timestamp && (
                      <span className="font-mono-tight text-[10px] text-muted-foreground/70">{row.timestamp}</span>
                    )}
                  </div>
                  <div className="mt-1 text-red-100">{row.task}</div>
                  {row.artifact && (
                    <div className="mt-0.5 truncate font-mono-tight text-[10px] text-muted-foreground/70">
                      {row.artifact}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </section>

      {/* 4. Latest 5 Directives / Messages */}
      <section className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">Directives</div>
            <h2 className="mt-1 text-sm font-semibold text-foreground">Latest 5 operator messages</h2>
          </div>
        </div>
        <div className="mt-3 space-y-1.5">
          {directiveRows.length === 0 ? (
            <p className="text-xs text-muted-foreground">No recent 💬 rows on the taskboard.</p>
          ) : (
            directiveRows.map((row, i) => {
              const avatar = getAgentAvatar(row.owner)
              return (
                <div
                  key={`directive-${i}`}
                  className={`rounded-md border-l-2 ${avatar.borderClass} ${avatar.bgClass} px-3 py-2 text-xs`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`font-medium ${avatar.nameClass}`}>
                      {avatar.icon} {row.owner || 'operator'}
                    </span>
                    {row.timestamp && (
                      <span className="font-mono-tight text-[10px] text-muted-foreground/70">
                        {(() => {
                          const d = new Date(row.timestamp)
                          return Number.isNaN(d.getTime())
                            ? row.timestamp
                            : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
                        })()}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-foreground/90">{row.task}</div>
                </div>
              )
            })
          )}
        </div>
      </section>

      {/* 5. Active Pipelines summary */}
      <section className="rounded-xl border border-border bg-card/80 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">Active pipelines</div>
            <h2 className="mt-1 text-sm font-semibold text-foreground">Realtor + Roofer — next action + blockers</h2>
          </div>
        </div>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {cashflow?.pipelines?.slice(0, 2).map((p) => (
            <div
              key={p.id}
              className={`rounded-lg border bg-background/40 p-3 ${
                p.status === 'ready'
                  ? 'border-emerald-500/25'
                  : 'border-amber-500/25'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-semibold text-foreground">{p.name}</div>
                <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                  {p.price}
                </span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{p.nextAction}</p>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    p.blockers.length === 0
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                      : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {p.blockers.length} blocker{p.blockers.length === 1 ? '' : 's'}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 ${
                    p.status === 'ready'
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                      : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {p.status === 'ready' ? 'Ready' : 'Needs work'}
                </span>
              </div>
            </div>
          ))}
          {!cashflow && (
            <p className="text-xs text-muted-foreground">Loading pipelines...</p>
          )}
        </div>
      </section>

      {/* Embedded cashflow cockpit — full detail below the fold */}
      <HiveCashflowPanel embedded />
    </div>
  )
}

// ---------- Small helpers ----------

function OutcomeCard({
  label,
  value,
  hint,
  tone,
}: {
  label: string
  value: string
  hint: string
  tone: 'good' | 'watch' | 'bad' | 'neutral'
}) {
  const toneClass: Record<string, string> = {
    good: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
    watch: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    bad: 'border-red-500/25 bg-red-500/10 text-red-300',
    neutral: 'border-border bg-secondary/40 text-muted-foreground',
  }
  return (
    <div className={`rounded-lg border px-3 py-2 ${toneClass[tone]}`}>
      <div className="text-[10px] uppercase tracking-wide opacity-70">{label}</div>
      <div className="mt-1 font-mono-tight text-xl font-semibold">{value}</div>
      <div className="text-[10px] opacity-70">{hint}</div>
    </div>
  )
}
