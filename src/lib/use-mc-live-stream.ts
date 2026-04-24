'use client'

import { useEffect, useRef, useState, useCallback } from 'react'

/**
 * Every named SSE event that `/api/war-room/stream` currently fans out.
 * Keep in sync with the stream route.
 */
export type McLiveStreamEventType =
  | 'taskboard-row'
  | 'chief-heartbeat'
  | 'paperclip-heartbeat'
  | 'outbound-send'
  | 'n8n-execution'
  | 'cashflow-update'
  | 'agent-update'
  | 'sessions-update'
  | 'gateway-update'
  | 'ping'
  | 'reconnect'
  | 'connected'

export type McStreamStatus = 'connecting' | 'open' | 'reconnecting'

interface UseMcLiveStreamOptions {
  /**
   * Event type → handler map. Each handler receives the parsed JSON payload
   * (or null if the event payload was not valid JSON). If a handler returns
   * a truthy key string, that key is used to debounce refetch triggers so
   * rapid bursts coalesce into a single call (see `debounceMs`).
   */
  on: Partial<Record<McLiveStreamEventType, (data: unknown) => void>>
  /**
   * Per-handler debounce (ms). Default 500. Handlers are called at most once
   * per key within this window. Pass 0 to disable debouncing.
   */
  debounceMs?: number
  /** Stream URL. Defaults to `/api/war-room/stream`. */
  url?: string
}

/**
 * Shared MC SSE client.
 *
 * Subscribes to /api/war-room/stream, auto-reconnects on drop / server
 * `reconnect` event / lifetime cap, and coalesces burst events (multiple
 * heartbeats in < debounceMs collapse to one refetch trigger).
 *
 * Returns:
 *   - status:       'connecting' | 'open' | 'reconnecting'
 *   - lastPingAt:   epoch ms of last `ping` event (null until first tick)
 *
 * The caller wires handlers via options.on; in each handler they typically
 * call a refetch or mutator. Handlers are automatically debounced to 500ms
 * per event type so a 20-heartbeat burst fires one refetch, not 20.
 */
export function useMcLiveStream({
  on,
  debounceMs = 500,
  url = '/api/war-room/stream',
}: UseMcLiveStreamOptions): { status: McStreamStatus; lastPingAt: number | null } {
  const [status, setStatus] = useState<McStreamStatus>('connecting')
  const [lastPingAt, setLastPingAt] = useState<number | null>(null)

  const onRef = useRef(on)
  useEffect(() => {
    onRef.current = on
  }, [on])

  // Per-event debounce tracking so bursty streams don't thrash panel refetches.
  const pendingRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const fire = useCallback(
    (type: McLiveStreamEventType, data: unknown) => {
      const handler = onRef.current[type]
      if (!handler) return
      if (debounceMs <= 0) {
        handler(data)
        return
      }
      const existing = pendingRef.current.get(type)
      if (existing) clearTimeout(existing)
      const t = setTimeout(() => {
        pendingRef.current.delete(type)
        try {
          handler(data)
        } catch {
          /* swallow — one bad handler must not kill the stream loop */
        }
      }, debounceMs)
      pendingRef.current.set(type, t)
    },
    [debounceMs],
  )

  useEffect(() => {
    let es: EventSource | null = null
    let closed = false
    let reopenTimer: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      if (closed) return
      setStatus((s) => (s === 'open' ? s : 'connecting'))
      try {
        es = new EventSource(url)
      } catch {
        setStatus('reconnecting')
        reopenTimer = setTimeout(connect, 3_000)
        return
      }

      es.addEventListener('open', () => {
        if (closed) return
        setStatus('open')
      })

      const types: McLiveStreamEventType[] = [
        'taskboard-row',
        'chief-heartbeat',
        'paperclip-heartbeat',
        'outbound-send',
        'n8n-execution',
        'cashflow-update',
        'agent-update',
        'sessions-update',
        'gateway-update',
        'connected',
      ]
      for (const t of types) {
        es.addEventListener(t, (e) => {
          const ev = e as MessageEvent
          let data: unknown = null
          try {
            data = JSON.parse(ev.data)
          } catch {
            /* non-JSON payload is fine */
          }
          fire(t, data)
        })
      }

      // Keep ping separate — it drives the live/reconnecting badge age.
      es.addEventListener('ping', (e) => {
        const ev = e as MessageEvent
        try {
          const data = JSON.parse(ev.data)
          setLastPingAt(new Date(data.ts).getTime() || Date.now())
        } catch {
          setLastPingAt(Date.now())
        }
        fire('ping', null)
      })

      es.addEventListener('reconnect', () => {
        setStatus('reconnecting')
        try { es?.close() } catch { /* noop */ }
        es = null
        reopenTimer = setTimeout(connect, 250)
      })

      es.addEventListener('error', () => {
        if (closed) return
        setStatus('reconnecting')
        try { es?.close() } catch { /* noop */ }
        es = null
        reopenTimer = setTimeout(connect, 3_000)
      })
    }

    connect()

    return () => {
      closed = true
      if (reopenTimer) clearTimeout(reopenTimer)
      // Copy ref into local at cleanup-time per react-hooks/exhaustive-deps.
      const pending = pendingRef.current
      for (const t of pending.values()) clearTimeout(t)
      pending.clear()
      try { es?.close() } catch { /* noop */ }
    }
  }, [url, fire])

  return { status, lastPingAt }
}

/**
 * Tiny helper so panels can render a consistent "🟢 live / ⚠ reconnecting"
 * pill without duplicating the conditional JSX everywhere.
 */
export function liveBadgeLabel(status: McStreamStatus): {
  label: string
  tone: 'good' | 'watch' | 'neutral'
} {
  if (status === 'open') return { label: '🟢 live', tone: 'good' }
  if (status === 'reconnecting') return { label: '⚠ reconnecting', tone: 'watch' }
  return { label: 'connecting…', tone: 'neutral' }
}
