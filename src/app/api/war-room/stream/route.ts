import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { readTaskboardRowsNewestFirst, TASKBOARD_PATH, type TaskboardRow } from '@/lib/taskboard'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import Database from 'better-sqlite3'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const revalidate = 0

// ----- Source paths / tunables ---------------------------------------------
const HEARTBEAT_JSONL = '/Users/minihive/.hermes/chief-heartbeats.jsonl'
const LEAD_OUTREACH_DB = '/Users/minihive/.openclaw/memory/lead-outreach.sqlite'
const N8N_DB = '/Users/minihive/.n8n/.n8n/database.sqlite'
const PAPERCLIP_URL =
  'http://127.0.0.1:3100/api/companies/3e8cb68c-324b-4342-a139-068db3251fc0/agents'
// Proof-asset watch surface — new files here mean the realtor pipeline just
// gained a clip/still. We poll mtime (not fs.watch) because this is an
// external-to-Next directory that may not exist at boot.
const LUXURY_IMAGES_DIR = '/Users/minihive/HIVE-AGENTS/luxury-listing-machine/1351-cocoanut/images'
const LUXURY_VIDEOS_DIR = '/Users/minihive/HIVE-AGENTS/luxury-listing-machine/1351-cocoanut/videos'

const POLL_PAPERCLIP_MS = 15_000
const POLL_SEND_MS = 30_000
const POLL_N8N_MS = 15_000
const POLL_SESSIONS_MS = 30_000
const POLL_GATEWAYS_MS = 30_000
const POLL_LUXURY_MS = 30_000
const PING_MS = 10_000
const HEARTBEAT_COMMENT_MS = 15_000
const TASKBOARD_WATCH_MS = 1_000
const JSONL_WATCH_MS = 1_000
const AGENT_UPDATE_DEBOUNCE_MS = 1_000
const MAX_LIFETIME_MS = 10 * 60 * 1_000

// ----- Types ---------------------------------------------------------------
interface PaperclipAgent {
  id: string
  name: string
  status?: string | null
  lastHeartbeatAt?: string | null
}

interface SentOutreachRow {
  id: number
  normalized_email: string | null
  business_name: string | null
  campaign_name: string | null
  sent_at: string | null
}

interface N8nExecutionRow {
  id: number
  workflowId: string | null
  status: string | null
  startedAt: string | null
}

/**
 * GET /api/war-room/stream — Server-Sent Events fan-out of live HIVE activity.
 *
 * Event types emitted:
 *   - `ping`              : keepalive (every 10s)
 *   - `taskboard-row`     : new SHARED-TASKBOARD.md row appended
 *   - `chief-heartbeat`   : new line in ~/.hermes/chief-heartbeats.jsonl
 *   - `paperclip-heartbeat`: Paperclip agent lastHeartbeatAt flipped
 *   - `outbound-send`     : new row in sent_outreach (lead-outreach.sqlite)
 *   - `n8n-execution`     : new row in n8n execution_entity
 *   - `cashflow-update`   : taskboard / outbound / luxury asset signal (panels refetch)
 *   - `agent-update`      : coalesced chief-/paperclip-heartbeat signal (1s debounce)
 *   - `sessions-update`   : /api/sessions total count changed
 *   - `gateway-update`    : /api/gateways status flip for any gateway
 *   - `reconnect`         : server is closing the stream at 10 min, reopen
 *
 * Never crashes the stream on a per-source error — the failing tick is
 * skipped and the rest of the fan-out continues. Role: viewer+.
 *
 * Stripe/revenue is intentionally NOT streamed here — the Stripe key is
 * offline and /api/revenue already degrades gracefully via a `note` field.
 */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const encoder = new TextEncoder()

  // Cleanup registry (populated in start(), drained in cancel()/abort()).
  const timers: NodeJS.Timeout[] = []
  const filesWatched: string[] = []
  let dbSent: Database.Database | null = null
  let dbN8n: Database.Database | null = null
  let closed = false
  const extraTimeouts: NodeJS.Timeout[] = []

  const cleanup = () => {
    if (closed) return
    closed = true
    for (const t of timers) {
      try { clearInterval(t); clearTimeout(t) } catch { /* noop */ }
    }
    for (const t of extraTimeouts) {
      try { clearTimeout(t) } catch { /* noop */ }
    }
    for (const p of filesWatched) {
      try { fs.unwatchFile(p) } catch { /* noop */ }
    }
    try { dbSent?.close() } catch { /* noop */ }
    try { dbN8n?.close() } catch { /* noop */ }
  }

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return
        try {
          const payload = typeof data === 'string' ? data : JSON.stringify(data)
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${payload}\n\n`))
        } catch {
          cleanup()
        }
      }
      const sendComment = (msg: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`: ${msg}\n\n`))
        } catch {
          cleanup()
        }
      }

      // Greet the client.
      send('connected', { ts: new Date().toISOString() })

      // ---------- Shared helpers for coalesced / debounced emits -----------
      // agent-update: one event per window, regardless of how many chief or
      // paperclip heartbeats fire inside it. Panels only care that *some*
      // agent state changed.
      let agentUpdateTimer: NodeJS.Timeout | null = null
      let agentUpdatePayload: { chiefs: Set<string>; at: number } = {
        chiefs: new Set(),
        at: 0,
      }
      const pokeAgentUpdate = (chief?: string | null) => {
        if (closed) return
        if (chief) agentUpdatePayload.chiefs.add(String(chief).toLowerCase())
        agentUpdatePayload.at = Date.now()
        if (agentUpdateTimer) return
        const t = setTimeout(() => {
          if (closed) return
          const chiefs = Array.from(agentUpdatePayload.chiefs)
          send('agent-update', {
            ts: new Date(agentUpdatePayload.at).toISOString(),
            chiefs,
            count: chiefs.length,
          })
          agentUpdatePayload = { chiefs: new Set(), at: 0 }
          agentUpdateTimer = null
        }, AGENT_UPDATE_DEBOUNCE_MS) as unknown as NodeJS.Timeout
        agentUpdateTimer = t
        extraTimeouts.push(t)
      }

      // cashflow-update: coalesced signal that one of the revenue-feeding
      // sources changed (taskboard row, outbound send, luxury asset).
      // Payload carries `pipeline: 'roofer' | 'realtor' | 'both'` so panels
      // can decide which card to refetch.
      let cashflowTimer: NodeJS.Timeout | null = null
      let cashflowPipelines: Set<'roofer' | 'realtor' | 'both'> = new Set()
      const pokeCashflow = (pipeline: 'roofer' | 'realtor' | 'both') => {
        if (closed) return
        cashflowPipelines.add(pipeline)
        if (cashflowTimer) return
        const t = setTimeout(() => {
          if (closed) return
          const pipes = Array.from(cashflowPipelines)
          const effective: 'roofer' | 'realtor' | 'both' = pipes.includes('both')
            ? 'both'
            : pipes.length === 2
              ? 'both'
              : (pipes[0] ?? 'both')
          send('cashflow-update', {
            ts: new Date().toISOString(),
            pipeline: effective,
          })
          cashflowPipelines = new Set()
          cashflowTimer = null
        }, 500) as unknown as NodeJS.Timeout
        cashflowTimer = t
        extraTimeouts.push(t)
      }

      // ---------- 1) Heartbeat comment to keep proxies open -----------------
      timers.push(
        setInterval(() => sendComment('keepalive'), HEARTBEAT_COMMENT_MS) as unknown as NodeJS.Timeout,
      )

      // ---------- 2) Self-ping (client liveness dot) ------------------------
      timers.push(
        setInterval(() => send('ping', { ts: new Date().toISOString() }), PING_MS) as unknown as NodeJS.Timeout,
      )

      // ---------- 3) Taskboard file-watch -----------------------------------
      try {
        let lastSize = 0
        try {
          const st = await fsp.stat(TASKBOARD_PATH)
          lastSize = st.size
        } catch { /* file may not yet exist */ }

        const taskboardSeen = new Set<string>()
        // Seed the seen set with the current tail so we don't re-emit history.
        try {
          const seed = await readTaskboardRowsNewestFirst(48)
          for (const r of seed) taskboardSeen.add(rowKey(r))
        } catch { /* fall through */ }

        filesWatched.push(TASKBOARD_PATH)
        fs.watchFile(TASKBOARD_PATH, { interval: TASKBOARD_WATCH_MS }, (curr, prev) => {
          if (closed) return
          if (curr.size <= prev.size && curr.size <= lastSize) return
          lastSize = curr.size
          readTaskboardRowsNewestFirst(24)
            .then((rows) => {
              // Walk oldest → newest so events fire in insertion order.
              const ordered = [...rows].reverse()
              for (const row of ordered) {
                const key = rowKey(row)
                if (taskboardSeen.has(key)) continue
                taskboardSeen.add(key)
                send('taskboard-row', row)
                // New taskboard row may have changed pipeline state — let
                // cashflow/today/pipeline panels know. We don't try to parse
                // the row; 'both' is fair (cheap refetch, happens rarely).
                pokeCashflow('both')
              }
              // Cap seen-set to avoid unbounded growth on long sessions.
              if (taskboardSeen.size > 500) {
                const trim = Array.from(taskboardSeen).slice(-250)
                taskboardSeen.clear()
                for (const k of trim) taskboardSeen.add(k)
              }
            })
            .catch(() => { /* swallow per-tick read error */ })
        })
      } catch (err) {
        logger.warn({ err }, 'war-room/stream: taskboard watch init failed')
      }

      // ---------- 4) Chief-heartbeat JSONL file-watch -----------------------
      try {
        // Ensure file exists so watchFile fires even before the first write.
        try { await fsp.mkdir('/Users/minihive/.hermes', { recursive: true }) } catch { /* noop */ }
        try { await fsp.access(HEARTBEAT_JSONL) } catch { await fsp.writeFile(HEARTBEAT_JSONL, '', 'utf8') }

        let hbSize = 0
        try {
          const st = await fsp.stat(HEARTBEAT_JSONL)
          hbSize = st.size
        } catch { /* noop */ }

        filesWatched.push(HEARTBEAT_JSONL)
        fs.watchFile(HEARTBEAT_JSONL, { interval: JSONL_WATCH_MS }, async (curr) => {
          if (closed) return
          if (curr.size <= hbSize) return
          const prevSize = hbSize
          hbSize = curr.size
          try {
            const fh = await fsp.open(HEARTBEAT_JSONL, 'r')
            try {
              const length = curr.size - prevSize
              const buf = Buffer.alloc(length)
              await fh.read(buf, 0, length, prevSize)
              const text = buf.toString('utf8')
              for (const raw of text.split('\n')) {
                const line = raw.trim()
                if (!line) continue
                try {
                  const evt = JSON.parse(line)
                  send('chief-heartbeat', evt)
                  pokeAgentUpdate(evt?.chief ?? null)
                } catch {
                  // ignore bad lines
                }
              }
            } finally {
              await fh.close()
            }
          } catch { /* swallow per-tick read error */ }
        })
      } catch (err) {
        logger.warn({ err }, 'war-room/stream: heartbeat-jsonl watch init failed')
      }

      // ---------- 5) Paperclip polling --------------------------------------
      const lastPaperclip = new Map<string, string | null>()
      const pollPaperclip = async () => {
        if (closed) return
        try {
          const ac = new AbortController()
          const to = setTimeout(() => ac.abort(), 1_000)
          const res = await fetch(PAPERCLIP_URL, { signal: ac.signal, cache: 'no-store' })
          clearTimeout(to)
          if (!res.ok) return
          const agents = (await res.json()) as PaperclipAgent[]
          if (!Array.isArray(agents)) return
          for (const a of agents) {
            const prev = lastPaperclip.get(a.id)
            if (prev === undefined) {
              lastPaperclip.set(a.id, a.lastHeartbeatAt ?? null)
              continue
            }
            if (prev !== (a.lastHeartbeatAt ?? null)) {
              lastPaperclip.set(a.id, a.lastHeartbeatAt ?? null)
              send('paperclip-heartbeat', {
                chief: a.name,
                lastHeartbeatAt: a.lastHeartbeatAt ?? null,
                status: a.status ?? null,
              })
              pokeAgentUpdate(a.name)
            }
          }
        } catch { /* swallow */ }
      }
      pollPaperclip().catch(() => { /* noop */ })
      timers.push(setInterval(pollPaperclip, POLL_PAPERCLIP_MS) as unknown as NodeJS.Timeout)

      // ---------- 6) sent_outreach polling ----------------------------------
      let maxSentId = 0
      const pollSent = () => {
        if (closed) return
        try {
          if (!dbSent) {
            dbSent = new Database(LEAD_OUTREACH_DB, { readonly: true, fileMustExist: true })
          }
          const rows = dbSent.prepare(
            `SELECT id, normalized_email, business_name, campaign_name, sent_at
             FROM sent_outreach
             WHERE id > ?
             ORDER BY id ASC
             LIMIT 25`,
          ).all(maxSentId) as SentOutreachRow[]
          // Seed on first tick so we only emit new rows going forward.
          if (maxSentId === 0 && rows.length > 0) {
            maxSentId = rows[rows.length - 1].id
            return
          }
          for (const r of rows) {
            if (r.id > maxSentId) maxSentId = r.id
            send('outbound-send', {
              id: r.id,
              to: r.normalized_email,
              subject: r.campaign_name || r.business_name || '(unknown)',
              sent_at: r.sent_at,
            })
            // Outbound send = roofer pipeline signal (home-services/FDME lane).
            pokeCashflow('roofer')
          }
        } catch {
          try { dbSent?.close() } catch { /* noop */ }
          dbSent = null
        }
      }
      pollSent()
      timers.push(setInterval(pollSent, POLL_SEND_MS) as unknown as NodeJS.Timeout)

      // ---------- 7) n8n execution polling ----------------------------------
      let maxN8nId = 0
      const pollN8n = () => {
        if (closed) return
        try {
          if (!dbN8n) {
            dbN8n = new Database(N8N_DB, { readonly: true, fileMustExist: true })
          }
          const rows = dbN8n.prepare(
            `SELECT id, workflowId, status, startedAt
             FROM execution_entity
             WHERE id > ?
             ORDER BY id ASC
             LIMIT 25`,
          ).all(maxN8nId) as N8nExecutionRow[]
          if (maxN8nId === 0 && rows.length > 0) {
            maxN8nId = rows[rows.length - 1].id
            return
          }
          for (const r of rows) {
            if (r.id > maxN8nId) maxN8nId = r.id
            send('n8n-execution', {
              id: r.id,
              workflowId: r.workflowId,
              status: r.status,
              startedAt: r.startedAt,
            })
          }
        } catch {
          try { dbN8n?.close() } catch { /* noop */ }
          dbN8n = null
        }
      }
      pollN8n()
      timers.push(setInterval(pollN8n, POLL_N8N_MS) as unknown as NodeJS.Timeout)

      // ---------- 8) Luxury-listing asset directory poll --------------------
      // New images/videos landing in the flagship listing folder = a realtor
      // proof-surface just updated. We stat the directory cheaply every 30s
      // and compare newest mtime; any bump triggers a cashflow-update for
      // the realtor pipeline.
      const luxuryDirs = [
        { path: LUXURY_IMAGES_DIR, lastMax: 0 },
        { path: LUXURY_VIDEOS_DIR, lastMax: 0 },
      ]
      const pollLuxury = async () => {
        if (closed) return
        for (const d of luxuryDirs) {
          try {
            const entries = await fsp.readdir(d.path)
            let max = 0
            for (const name of entries) {
              try {
                const st = await fsp.stat(`${d.path}/${name}`)
                if (st.mtimeMs > max) max = st.mtimeMs
              } catch { /* skip unreadable entry */ }
            }
            if (d.lastMax === 0) {
              d.lastMax = max
              continue
            }
            if (max > d.lastMax) {
              d.lastMax = max
              pokeCashflow('realtor')
            }
          } catch {
            // Directory may not exist yet — that's fine.
          }
        }
      }
      pollLuxury().catch(() => { /* noop */ })
      timers.push(setInterval(pollLuxury, POLL_LUXURY_MS) as unknown as NodeJS.Timeout)

      // ---------- 9) Sessions count poll ------------------------------------
      // We hit the authenticated sessions endpoint by forwarding the caller's
      // cookie/api-key so requireRole() accepts the loopback request.
      let lastSessionsCount = -1
      const authHeaders: Record<string, string> = {}
      const cookie = request.headers.get('cookie')
      if (cookie) authHeaders.cookie = cookie
      const apiKey = request.headers.get('x-api-key')
      if (apiKey) authHeaders['x-api-key'] = apiKey
      const host = request.headers.get('host') || '127.0.0.1:3000'
      const proto = request.headers.get('x-forwarded-proto') || 'http'
      const selfBase = `${proto}://${host}`

      const pollSessions = async () => {
        if (closed) return
        try {
          const ac = new AbortController()
          const to = setTimeout(() => ac.abort(), 2_000)
          const res = await fetch(`${selfBase}/api/sessions`, {
            signal: ac.signal,
            cache: 'no-store',
            headers: authHeaders,
          })
          clearTimeout(to)
          if (!res.ok) return
          const json = (await res.json()) as { sessions?: unknown[] }
          const total = Array.isArray(json?.sessions) ? json.sessions.length : 0
          if (lastSessionsCount === -1) {
            lastSessionsCount = total
            return
          }
          if (total !== lastSessionsCount) {
            const delta = total - lastSessionsCount
            lastSessionsCount = total
            send('sessions-update', { total, delta, ts: new Date().toISOString() })
          }
        } catch { /* swallow */ }
      }
      pollSessions().catch(() => { /* noop */ })
      timers.push(setInterval(pollSessions, POLL_SESSIONS_MS) as unknown as NodeJS.Timeout)

      // ---------- 10) Gateways status-flip poll -----------------------------
      const lastGatewayStatus = new Map<string, string>()
      const pollGateways = async () => {
        if (closed) return
        try {
          const ac = new AbortController()
          const to = setTimeout(() => ac.abort(), 2_000)
          const res = await fetch(`${selfBase}/api/gateways`, {
            signal: ac.signal,
            cache: 'no-store',
            headers: authHeaders,
          })
          clearTimeout(to)
          if (!res.ok) return
          const json = (await res.json()) as {
            gateways?: Array<{ id?: number | string; name?: string; status?: string }>
          }
          const list = Array.isArray(json?.gateways) ? json.gateways : []
          const flips: Array<{ id: string; name: string; status: string; prev: string | null }> = []
          for (const gw of list) {
            const id = String(gw.id ?? gw.name ?? '')
            if (!id) continue
            const status = String(gw.status ?? 'unknown')
            const prev = lastGatewayStatus.get(id)
            if (prev === undefined) {
              lastGatewayStatus.set(id, status)
              continue
            }
            if (prev !== status) {
              lastGatewayStatus.set(id, status)
              flips.push({ id, name: String(gw.name ?? id), status, prev })
            }
          }
          if (flips.length > 0) {
            send('gateway-update', { flips, ts: new Date().toISOString() })
          }
        } catch { /* swallow */ }
      }
      pollGateways().catch(() => { /* noop */ })
      timers.push(setInterval(pollGateways, POLL_GATEWAYS_MS) as unknown as NodeJS.Timeout)

      // ---------- 11) Cap client lifetime at 10 min -------------------------
      timers.push(
        setTimeout(() => {
          send('reconnect', { reason: 'server-rotation', after_ms: MAX_LIFETIME_MS })
          // Brief delay so the client sees the event before we tear down.
          setTimeout(() => {
            try { controller.close() } catch { /* noop */ }
            cleanup()
          }, 250)
        }, MAX_LIFETIME_MS) as unknown as NodeJS.Timeout,
      )
    },
    cancel() {
      cleanup()
    },
  })

  request.signal.addEventListener('abort', cleanup, { once: true })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}

function rowKey(row: TaskboardRow): string {
  return `${row.timestamp || ''}|${row.owner}|${row.task}`
}
