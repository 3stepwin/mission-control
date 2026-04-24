'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ChatInput } from '@/components/chat/chat-input'
import { getAgentAvatar } from '@/lib/war-room-avatars'
import { useMissionControl } from '@/store'

type IconName = 'zap' | 'activity' | 'shield' | 'users' | 'target' | 'credit-card'

function Icon({ name, className = '', size = 14 }: { name: IconName; className?: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.5',
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className,
  }

  if (name === 'activity') {
    return <svg {...common}><path d="M1.5 8h3l1.5-4 3 8 1.5-4h4" /></svg>
  }
  if (name === 'shield') {
    return <svg {...common}><path d="M8 1.5l5 2v4.2c0 3.2-2 5.5-5 6.8-3-1.3-5-3.6-5-6.8V3.5l5-2z" /></svg>
  }
  if (name === 'users') {
    return <svg {...common}><circle cx="6" cy="5" r="2.5" /><path d="M1.5 14c.5-3 2.2-4.5 4.5-4.5s4 1.5 4.5 4.5" /><path d="M10.5 7.5c1.7.2 3 1.7 3.5 4" /></svg>
  }
  if (name === 'target') {
    return <svg {...common}><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2.5" /><path d="M8 1v2M8 13v2M1 8h2M13 8h2" /></svg>
  }
  if (name === 'credit-card') {
    return <svg {...common}><rect x="1.5" y="3.5" width="13" height="9" rx="1.5" /><path d="M1.5 6.5h13M4 10h3" /></svg>
  }
  return <svg {...common}><path d="M8.5 1.5L3 9h4.5L7.5 14.5 13 7H8.5l0-5.5z" /></svg>
}

interface TaskboardRow {
  status: string
  owner: string
  task: string
  artifact: string
  timestamp?: string
  _optimistic?: boolean
  _clientId?: string
}

interface TaskboardResponse {
  rows: TaskboardRow[]
  updatedAt: string
}

type StreamEventType =
  | 'taskboard-row'
  | 'chief-heartbeat'
  | 'paperclip-heartbeat'
  | 'outbound-send'
  | 'n8n-execution'

interface StreamEvent {
  id: string
  type: StreamEventType
  at: number
  label: string
  detail?: string
  chief?: string
}

const MAX_LIVE_EVENTS = 20

function formatUpdated(iso: string | null): string {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return iso
  }
}

function extractArtifactUrl(artifact: string): string | null {
  if (!artifact) return null
  const match = artifact.match(/https?:\/\/[^\s)]+/)
  return match ? match[0] : null
}

/**
 * War Room panel — in-dashboard surface for the live taskboard feed + operator
 * chat input. Routed from ContentRouter via `case 'war-room'`. Mirrors the
 * standalone `/war-room` page so Garfield can reach the same surface from the
 * owner cockpit nav-rail without typing a URL.
 */
export function WarRoomPanel() {
  const metrics = {
    leads: '11,562',
    scans: '3,446',
    priority: 'FDME ROOFING',
    revenue: '$0.00 (7-day)',
  }

  const [rows, setRows] = useState<TaskboardRow[]>([])
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  const [deliberateError, setDeliberateError] = useState<string | null>(null)
  const [directiveError, setDirectiveError] = useState<string | null>(null)
  const [isDeliberating, setIsDeliberating] = useState(false)
  const [isDirecting, setIsDirecting] = useState(false)
  const [lastRouting, setLastRouting] = useState<{
    chiefs: string[]
    reasoning: string
    ts: string
  } | null>(null)
  const [liveEvents, setLiveEvents] = useState<StreamEvent[]>([])
  const [streamState, setStreamState] = useState<'connecting' | 'open' | 'reconnecting'>('connecting')
  const [lastPingAt, setLastPingAt] = useState<number | null>(null)
  const [chiefsAliveLast60s, setChiefsAliveLast60s] = useState<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const chiefsAliveRef = useRef<Map<string, number>>(new Map())
  const eventSeqRef = useRef(0)
  const chatInput = useMissionControl((s) => s.chatInput)
  const setChatInput = useMissionControl((s) => s.setChatInput)

  const fetchFeed = useCallback(async () => {
    try {
      const res = await fetch('/api/war-room/taskboard', { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as TaskboardResponse
      if (!mountedRef.current) return
      setRows((prev) => {
        const serverRows = json.rows || []
        const serverSignatures = new Set(serverRows.map((r) => `${r.timestamp || ''}|${r.task}`))
        const pendingOptimistic = prev.filter(
          (r) => r._optimistic && !serverSignatures.has(`${r.timestamp || ''}|${r.task}`)
        )
        return [...pendingOptimistic, ...serverRows]
      })
      setUpdatedAt(json.updatedAt)
      setFeedError(null)
    } catch (err) {
      if (!mountedRef.current) return
      setFeedError(err instanceof Error ? err.message : 'feed error')
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    fetchFeed()
    // Polling fallback — slowed from 2s → 4s when SSE is open, stays at 2s when reconnecting.
    // For simplicity we keep a single 2s interval; it's cheap and guarantees freshness
    // if the stream ever drops without our noticing.
    const id = setInterval(fetchFeed, 2000)
    return () => {
      mountedRef.current = false
      clearInterval(id)
    }
  }, [fetchFeed])

  const pushEvent = useCallback((evt: StreamEvent) => {
    setLiveEvents((prev) => {
      const next = [evt, ...prev]
      if (next.length > MAX_LIVE_EVENTS) next.length = MAX_LIVE_EVENTS
      return next
    })
  }, [])

  // SSE subscription with auto-reconnect on drop / reconnect event / lifetime cap.
  useEffect(() => {
    let es: EventSource | null = null
    let closed = false
    let reopenTimer: ReturnType<typeof setTimeout> | null = null

    const makeId = () => {
      eventSeqRef.current += 1
      return `ev-${Date.now()}-${eventSeqRef.current}`
    }

    const updateChiefsAlive = () => {
      const now = Date.now()
      const cutoff = now - 90_000 // consider "alive" if heartbeat <90s old
      const alive = new Set<string>()
      for (const [chief, ts] of chiefsAliveRef.current.entries()) {
        if (ts >= cutoff) alive.add(chief)
        else chiefsAliveRef.current.delete(chief)
      }
      setChiefsAliveLast60s(alive)
    }
    const aliveTimer = setInterval(updateChiefsAlive, 5_000)

    const connect = () => {
      if (closed) return
      setStreamState((s) => (s === 'open' ? s : 'connecting'))
      try {
        es = new EventSource('/api/war-room/stream')
      } catch {
        setStreamState('reconnecting')
        reopenTimer = setTimeout(connect, 3_000)
        return
      }

      es.addEventListener('open', () => setStreamState('open'))

      es.addEventListener('ping', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          setLastPingAt(new Date(data.ts).getTime() || Date.now())
        } catch {
          setLastPingAt(Date.now())
        }
      })

      es.addEventListener('taskboard-row', (e) => {
        const ev = e as MessageEvent
        try {
          const row = JSON.parse(ev.data) as TaskboardRow
          pushEvent({
            id: makeId(),
            type: 'taskboard-row',
            at: Date.now(),
            label: row.owner || 'unknown',
            detail: row.task,
            chief: row.owner,
          })
          // Re-fetch the taskboard immediately so the main feed reflects the new row
          // without waiting for the 2s polling tick.
          fetchFeed()
        } catch { /* noop */ }
      })

      es.addEventListener('chief-heartbeat', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          const chief = String(data.chief || '').toLowerCase()
          if (chief) chiefsAliveRef.current.set(chief, Date.now())
          pushEvent({
            id: makeId(),
            type: 'chief-heartbeat',
            at: Date.now(),
            label: chief || 'chief',
            detail: 'alive',
            chief,
          })
        } catch { /* noop */ }
      })

      es.addEventListener('paperclip-heartbeat', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          pushEvent({
            id: makeId(),
            type: 'paperclip-heartbeat',
            at: Date.now(),
            label: String(data.chief || 'paperclip'),
            detail: String(data.status || 'ping'),
          })
        } catch { /* noop */ }
      })

      es.addEventListener('outbound-send', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          pushEvent({
            id: makeId(),
            type: 'outbound-send',
            at: Date.now(),
            label: String(data.to || '(unknown)'),
            detail: String(data.subject || ''),
          })
        } catch { /* noop */ }
      })

      es.addEventListener('n8n-execution', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          pushEvent({
            id: makeId(),
            type: 'n8n-execution',
            at: Date.now(),
            label: `n8n #${data.id}`,
            detail: `${data.status || '?'} • ${data.workflowId || ''}`,
          })
        } catch { /* noop */ }
      })

      es.addEventListener('reconnect', () => {
        setStreamState('reconnecting')
        try { es?.close() } catch { /* noop */ }
        es = null
        reopenTimer = setTimeout(connect, 250)
      })

      es.addEventListener('error', () => {
        if (closed) return
        setStreamState('reconnecting')
        try { es?.close() } catch { /* noop */ }
        es = null
        // Exponential-ish backoff capped at 5s.
        reopenTimer = setTimeout(connect, 3_000)
      })
    }

    connect()

    return () => {
      closed = true
      if (reopenTimer) clearTimeout(reopenTimer)
      clearInterval(aliveTimer)
      try { es?.close() } catch { /* noop */ }
    }
  }, [fetchFeed, pushEvent])

  const handleDeliberate = useCallback(async (content: string) => {
    const trimmed = content.trim()
    if (!trimmed || isDeliberating) return
    setIsDeliberating(true)
    setDeliberateError(null)

    // Post operator row first so the feed shows the question immediately.
    try {
      await fetch('/api/war-room/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `[Ask All] ${trimmed}` }),
      })
    } catch {
      // Non-fatal, deliberation continues even if the operator echo fails.
    }
    fetchFeed()

    try {
      const res = await fetch('/api/war-room/deliberate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: trimmed }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `HTTP ${res.status}`)
      }
    } catch (err) {
      setDeliberateError(err instanceof Error ? err.message : 'deliberate failed')
    } finally {
      setIsDeliberating(false)
      fetchFeed()
    }
  }, [fetchFeed, isDeliberating])

  const handleDirective = useCallback(async (content: string) => {
    const trimmed = content.trim()
    if (!trimmed || isDirecting) return
    setIsDirecting(true)
    setDirectiveError(null)

    // Post operator row first so the feed shows the directive immediately.
    try {
      await fetch('/api/war-room/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `[Directive] ${trimmed}` }),
      })
    } catch {
      // Non-fatal, directive continues even if the operator echo fails.
    }
    fetchFeed()

    try {
      const res = await fetch('/api/war-room/directive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `HTTP ${res.status}`)
      }
      const selected = Array.isArray(json.selectedChiefs) ? (json.selectedChiefs as string[]) : []
      const reasoning = typeof json.reasoning === 'string' ? json.reasoning : ''
      setLastRouting({ chiefs: selected, reasoning, ts: new Date().toISOString() })
    } catch (err) {
      setDirectiveError(err instanceof Error ? err.message : 'directive failed')
    } finally {
      setIsDirecting(false)
      fetchFeed()
    }
  }, [fetchFeed, isDirecting])

  const tagColor = (status: string): string => {
    if (status.includes('✅')) return 'border-green-500/50 text-green-400'
    if (status.includes('🔄')) return 'border-orange-500/50 text-orange-400'
    if (status.includes('⏸')) return 'border-zinc-500/50 text-zinc-400'
    if (status.includes('🔴')) return 'border-red-500/50 text-red-400'
    if (status.includes('💬')) return 'border-blue-500/50 text-blue-400'
    return 'border-white/5 text-zinc-500'
  }

  return (
    <div className="p-8 bg-black min-h-full text-zinc-300 font-mono">
      <header className="flex justify-between items-center mb-8 border-b border-white/5 pb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-orange-600 rounded flex items-center justify-center shadow-[0_0_20px_rgba(234,88,12,0.4)]">
            <Icon name="zap" className="text-white" size={20} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white tracking-widest uppercase">HIVE WAR ROOM</h1>
            <p className="text-[10px] text-zinc-500 tracking-widest uppercase">SITUATION ROOM | OPERATOR: Garfield | Kairos Protocol v1.0</p>
          </div>
        </div>
        <div className="flex gap-4">
          <div className="px-3 py-1 bg-green-500/10 text-green-500 rounded-full text-[10px] font-bold border border-green-500/20 tracking-widest">GATEWAY ACTIVE</div>
        </div>
      </header>

      <div className="grid grid-cols-12 gap-8">
        {/* DASHBOARD FEED */}
        <div className="col-span-12 xl:col-span-8 space-y-4">
          <LiveActivityPanel
            events={liveEvents}
            streamState={streamState}
            lastPingAt={lastPingAt}
            chiefsAlive={chiefsAliveLast60s}
          />
          <section className="bg-zinc-900/40 border border-white/10 rounded-2xl p-8 h-[600px] flex flex-col backdrop-blur-md">
            <div className="flex items-center justify-between gap-2 mb-8 text-zinc-500 border-b border-white/5 pb-4">
              <div className="flex items-center gap-2">
                <Icon name="activity" className="text-orange-500" />
                <span className="text-[10px] font-bold uppercase tracking-widest">LIVE DISPATCH LOG</span>
              </div>
              <div className="flex items-center gap-3 text-[10px] uppercase tracking-widest">
                {feedError && <span className="text-red-400">feed: {feedError}</span>}
                <span className="text-zinc-500">
                  Last updated: <span className="text-zinc-300">{formatUpdated(updatedAt)}</span>
                </span>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto space-y-4 text-sm">
              {rows.length === 0 ? (
                <div className="text-zinc-600 text-xs italic">Awaiting first taskboard row…</div>
              ) : (
                rows.map((row, i) => {
                  const url = extractArtifactUrl(row.artifact)
                  const isChat = row.status.includes('💬') || row.status.includes('⚠️')
                  const avatar = isChat ? getAgentAvatar(row.owner) : null
                  const statusClass = tagColor(row.status)
                  const borderClass = avatar ? avatar.borderClass : statusClass.split(' ')[0]
                  const bgClass = avatar ? avatar.bgClass : ''
                  return (
                    <div
                      key={`${row._clientId || row.timestamp || i}-${i}`}
                      className={`flex gap-4 border-l-2 pl-4 transition-colors ${borderClass} ${statusClass.split(' ')[1] || ''} ${row._optimistic ? 'opacity-60' : ''} ${isChat ? `${bgClass} rounded-r-md py-1` : ''}`}
                    >
                      <span className="font-bold">[{avatar ? avatar.icon : row.status}]</span>
                      <div className="flex-1 min-w-0">
                        <span className={`uppercase text-[10px] font-bold block tracking-widest ${avatar ? avatar.nameClass : 'text-zinc-500'}`}>
                          {row.owner || 'unknown'}
                        </span>
                        <span className={`block break-words ${avatar ? 'text-zinc-100' : 'text-zinc-200'}`}>{row.task}</span>
                        {url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[10px] text-orange-400/80 hover:text-orange-300 underline break-all"
                          >
                            {url}
                          </a>
                        ) : row.artifact ? (
                          <span className="text-[10px] text-zinc-500 block break-words">{row.artifact}</span>
                        ) : null}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </section>

          {deliberateError && (
            <div className="px-4 py-2 text-[11px] border border-red-500/30 bg-red-500/10 text-red-400 rounded-lg">
              Ask All failed: {deliberateError}
            </div>
          )}
          {directiveError && (
            <div className="px-4 py-2 text-[11px] border border-red-500/30 bg-red-500/10 text-red-400 rounded-lg">
              Directive failed: {directiveError}
            </div>
          )}
          {isDeliberating && (
            <div className="px-4 py-2 text-[11px] border border-orange-500/30 bg-orange-500/10 text-orange-300 rounded-lg flex items-center gap-2">
              <span className="inline-block w-3 h-3 border-2 border-orange-300/30 border-t-orange-300 rounded-full animate-spin" />
              David + chiefs deliberating. Rows stream into the feed as each chief finishes.
            </div>
          )}
          {isDirecting && (
            <div className="px-4 py-2 text-[11px] border border-blue-500/30 bg-blue-500/10 text-blue-300 rounded-lg flex items-center gap-2">
              <span className="inline-block w-3 h-3 border-2 border-blue-300/30 border-t-blue-300 rounded-full animate-spin" />
              Routing directive to lane chiefs. Only the relevant chiefs respond.
            </div>
          )}
          {lastRouting && !isDirecting && (
            <div className="px-4 py-2 text-[11px] border border-blue-500/20 bg-blue-500/5 text-blue-300 rounded-lg">
              → Routed to:{' '}
              <span className="font-bold">
                {lastRouting.chiefs.length > 0
                  ? lastRouting.chiefs.map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join(', ')
                  : '(none)'}
              </span>
              {lastRouting.reasoning ? (
                <span className="text-blue-300/70"> ({lastRouting.reasoning})</span>
              ) : null}
            </div>
          )}

          <section className="bg-zinc-900/40 border border-white/10 rounded-2xl backdrop-blur-md overflow-hidden">
            <div className="px-4 pt-3 flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                Operator channel
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const content = chatInput.trim()
                    if (!content || isDirecting) return
                    handleDirective(content)
                    setChatInput('')
                  }}
                  disabled={isDirecting || !chatInput.trim()}
                  title="Route the directive to the 1-3 chiefs whose lane is affected. Default action on Enter."
                  className="text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-md border border-blue-500/60 bg-blue-500/10 text-blue-200 hover:bg-blue-500/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {isDirecting ? 'Routing...' : 'Send Directive'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const content = chatInput.trim()
                    if (!content || isDeliberating) return
                    handleDeliberate(content)
                    setChatInput('')
                  }}
                  disabled={isDeliberating || !chatInput.trim()}
                  title="Fan the current message out to every chief. Slow. David synthesizes last."
                  className="text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-md border border-orange-500/50 text-orange-300 hover:bg-orange-500/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {isDeliberating ? 'Deliberating...' : 'Ask All (slow)'}
                </button>
              </div>
            </div>
            <ChatInput onSend={(content) => handleDirective(content)} agents={[]} />
          </section>
        </div>

        {/* METRICS SIDEBAR */}
        <div className="col-span-12 xl:col-span-4 space-y-6">
          <section className="bg-zinc-900/20 border border-white/5 rounded-2xl p-6">
            <div className="flex items-center gap-2 mb-4 text-zinc-500 italic uppercase text-[10px] tracking-widest">
              <Icon name="shield" /> Global State
            </div>
            <div className="space-y-4">
              <Metric label="Leads in DB" value={metrics.leads} icon={<Icon name="users" />} />
              <Metric label="Publishable Scans" value={metrics.scans} icon={<Icon name="target" />} color="text-orange-500" />
              <Metric label="Current Gear" value={metrics.priority} icon={<Icon name="zap" />} color="text-green-500" />
              <Metric label="Revenue" value={metrics.revenue} icon={<Icon name="credit-card" />} />
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

function Metric({
  label,
  value,
  icon,
  color = 'text-zinc-200',
}: {
  label: string
  value: string
  icon: React.ReactNode
  color?: string
}) {
  return (
    <div className="flex justify-between items-center p-3 border border-white/5 rounded-xl bg-black/40">
      <div className="flex items-center gap-2 text-zinc-500 text-[10px] uppercase font-bold tracking-tighter">
        {icon} {label}
      </div>
      <div className={`text-xs font-mono font-bold ${color}`}>{value}</div>
    </div>
  )
}

function formatRelTime(at: number): string {
  const diff = Math.max(0, Date.now() - at)
  if (diff < 5_000) return 'now'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s`
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`
  return `${Math.floor(diff / 3_600_000)}h`
}

function eventGlyph(type: StreamEventType): { glyph: string; color: string } {
  switch (type) {
    case 'taskboard-row':
      return { glyph: '✏️', color: 'text-zinc-200' }
    case 'chief-heartbeat':
      return { glyph: '🟢', color: 'text-green-400/70' }
    case 'paperclip-heartbeat':
      return { glyph: '🛰', color: 'text-sky-400/70' }
    case 'outbound-send':
      return { glyph: '📤', color: 'text-amber-300' }
    case 'n8n-execution':
      return { glyph: '⚡', color: 'text-violet-300' }
  }
}

/**
 * LiveActivityPanel — subscribes (via its parent's EventSource) and renders
 * the last 20 HIVE activity events newest-first. Heartbeats collapse into a
 * single "N chiefs alive" summary line so they don't drown out real signals.
 */
function LiveActivityPanel({
  events,
  streamState,
  lastPingAt,
  chiefsAlive,
}: {
  events: StreamEvent[]
  streamState: 'connecting' | 'open' | 'reconnecting'
  lastPingAt: number | null
  chiefsAlive: Set<string>
}) {
  // Filter out heartbeat noise for the main list; summarize it separately.
  const visible = events.filter((e) => e.type !== 'chief-heartbeat' && e.type !== 'paperclip-heartbeat').slice(0, 20)
  const pingAge = lastPingAt ? formatRelTime(lastPingAt) : '—'
  const badge = (() => {
    if (streamState === 'open') {
      return <span className="text-green-400">🟢 stream live · ping {pingAge}</span>
    }
    if (streamState === 'reconnecting') {
      return <span className="text-amber-400">⚠ reconnecting…</span>
    }
    return <span className="text-zinc-500">connecting…</span>
  })()

  return (
    <section className="bg-zinc-900/40 border border-white/10 rounded-2xl p-6 backdrop-blur-md">
      <div className="flex items-center justify-between gap-2 mb-4 text-zinc-500 border-b border-white/5 pb-3">
        <div className="flex items-center gap-2">
          <Icon name="activity" className="text-green-500" />
          <span className="text-[10px] font-bold uppercase tracking-widest">LIVE ACTIVITY</span>
          <span className="text-[10px] text-green-400/70 ml-3">
            🟢 {chiefsAlive.size} / 10 chiefs alive (60s)
          </span>
        </div>
        <div className="text-[10px] uppercase tracking-widest">{badge}</div>
      </div>
      {visible.length === 0 ? (
        <div className="text-zinc-600 text-xs italic">Awaiting first live event…</div>
      ) : (
        <ul className="space-y-1.5 text-[12px]">
          {visible.map((e) => {
            const g = eventGlyph(e.type)
            return (
              <li key={e.id} className={`flex gap-3 items-start ${g.color}`}>
                <span className="w-5 text-center">{g.glyph}</span>
                <span className="uppercase text-[9px] tracking-widest text-zinc-500 w-14 pt-[3px]">
                  {e.type.replace('-', ' ')}
                </span>
                <span className="flex-1 min-w-0 truncate">
                  <span className="font-bold mr-2">{e.label}</span>
                  {e.detail ? <span className="text-zinc-400">{e.detail}</span> : null}
                </span>
                <span className="text-[10px] text-zinc-500 pt-[3px] shrink-0">{formatRelTime(e.at)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
