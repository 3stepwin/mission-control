'use client'

/**
 * Hermes Gateway widget
 *
 * At-a-glance status of the Hermes Agent gateway and its integration with
 * Mission Control. Polls /api/hermes every 30s.
 *
 * Shows:
 *   - installed       — is ~/.hermes/ present on disk?
 *   - gatewayRunning  — is the gateway process alive (~/.hermes/gateway.pid)?
 *   - hookInstalled   — is the MC hook installed under ~/.hermes/hooks/mission-control/?
 *   - activeSessions  — how many hermes sessions are currently active
 *   - cronJobCount    — how many hermes cron jobs are registered
 *   - memoryEntries   — how many entries in hermes agent memory
 *
 * Lets the user install / uninstall the MC → Hermes hook with one click.
 * The hook is written to ~/.hermes/hooks/mission-control/ and posts every
 * agent:start / agent:end / session:start / session:end / tool:call event
 * to the canonical /api/agent-actions endpoint.
 */

import { useCallback, useEffect, useState } from 'react'

interface HermesShim {
  url: string
  ok: boolean
  port?: number
  hermes_bin?: string
  sessions?: Record<string, string>
  error?: string
}

interface HermesStatus {
  installed: boolean
  gatewayRunning: boolean
  hookInstalled: boolean
  activeSessions: number
  cronJobCount: number
  memoryEntries: number
  hookDir?: string
  shim?: HermesShim | null
}

type StatusTone = 'green' | 'amber' | 'red' | 'grey'

function Dot({ tone }: { tone: StatusTone }) {
  const palette: Record<StatusTone, string> = {
    green: '#34d399',
    amber: '#f59e0b',
    red: '#f87171',
    grey: '#6b7280',
  }
  return (
    <span
      style={{ background: palette[tone], width: 8, height: 8 }}
      className="inline-block rounded-full"
      aria-hidden
    />
  )
}

function StatusRow({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: StatusTone
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <div className="flex items-center gap-2">
        <Dot tone={tone} />
        <span className="text-[11px] text-slate-400">{label}</span>
      </div>
      <span className="text-[11px] font-mono text-slate-200">{value}</span>
    </div>
  )
}

function MetricCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex-1 rounded border border-slate-700/60 bg-slate-900/60 px-2 py-2 text-center">
      <div className="text-[18px] font-bold text-slate-200 leading-none">{value}</div>
      <div className="text-[10px] text-slate-500 mt-1 uppercase tracking-wide">
        {label}
      </div>
    </div>
  )
}

export function HermesGatewayWidget() {
  const [status, setStatus] = useState<HermesStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'install' | 'uninstall' | null>(null)
  const [flash, setFlash] = useState<string | null>(null)

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/hermes')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as HermesStatus
      setStatus(json)
      setError(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'fetch failed')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchStatus()
    const interval = setInterval(fetchStatus, 30_000)
    return () => clearInterval(interval)
  }, [fetchStatus])

  const doHookAction = useCallback(
    async (action: 'install-hook' | 'uninstall-hook') => {
      setBusy(action === 'install-hook' ? 'install' : 'uninstall')
      setFlash(null)
      try {
        const res = await fetch('/api/hermes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        })
        const json = (await res.json()) as { success?: boolean; message?: string; error?: string }
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
        setFlash(json.message || 'ok')
        await fetchStatus()
      } catch (e: unknown) {
        setFlash(e instanceof Error ? e.message : 'action failed')
      } finally {
        setBusy(null)
      }
    },
    [fetchStatus],
  )

  const installedTone: StatusTone = status?.installed ? 'green' : 'red'
  const gatewayTone: StatusTone = status?.gatewayRunning ? 'green' : status?.installed ? 'amber' : 'grey'
  const hookTone: StatusTone = status?.hookInstalled ? 'green' : 'amber'
  const shimTone: StatusTone = status?.shim?.ok ? 'green' : status?.shim ? 'red' : 'grey'
  const shimValue = status?.shim?.ok
    ? `up${status.shim.port ? ` :${status.shim.port}` : ''}`
    : status?.shim?.error
      ? status.shim.error.length > 28
        ? status.shim.error.slice(0, 25) + '…'
        : status.shim.error
      : 'unknown'

  const canInstall = !!status?.installed && !status?.hookInstalled
  const canUninstall = !!status?.hookInstalled

  return (
    <div className="panel">
      <div className="panel-header flex items-center justify-between">
        <h3 className="text-sm font-bold" style={{ color: '#f0a500' }}>
          Hermes Gateway
        </h3>
        <span className="text-[10px] text-slate-500 font-mono">
          {loading ? 'loading…' : error ? 'error' : 'live'}
        </span>
      </div>
      <div className="panel-body space-y-3">
        {error && (
          <div className="text-[11px] text-red-400 border border-red-900/50 bg-red-950/30 rounded px-2 py-1">
            {error}
          </div>
        )}

        {status && (
          <>
            <div>
              <StatusRow
                label="Installed (~/.hermes/)"
                value={status.installed ? 'yes' : 'no'}
                tone={installedTone}
              />
              <StatusRow
                label="Gateway process"
                value={status.gatewayRunning ? 'running' : 'stopped'}
                tone={gatewayTone}
              />
              <StatusRow
                label="MC hook"
                value={status.hookInstalled ? 'installed' : 'not installed'}
                tone={hookTone}
              />
              <StatusRow
                label="OpenAI shim (:8642)"
                value={shimValue}
                tone={shimTone}
              />
            </div>

            <div className="flex gap-2">
              <MetricCell label="Active sessions" value={status.activeSessions} />
              <MetricCell label="Cron jobs" value={status.cronJobCount} />
              <MetricCell label="Memory entries" value={status.memoryEntries} />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canInstall || busy !== null}
                onClick={() => doHookAction('install-hook')}
                className="flex-1 rounded border border-emerald-700/60 bg-emerald-900/30 px-3 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-900/60 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {busy === 'install' ? 'installing…' : 'Install MC hook'}
              </button>
              <button
                type="button"
                disabled={!canUninstall || busy !== null}
                onClick={() => doHookAction('uninstall-hook')}
                className="rounded border border-slate-700/60 bg-slate-900/60 px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-900 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {busy === 'uninstall' ? 'removing…' : 'Uninstall'}
              </button>
            </div>

            {flash && (
              <div className="text-[10px] text-slate-400 border border-slate-700/60 bg-slate-900/60 rounded px-2 py-1">
                {flash}
              </div>
            )}

            {!status.installed && (
              <div className="text-[10px] text-slate-500 leading-relaxed">
                Hermes CLI is not installed on this machine. Install it, start
                the gateway, then refresh this widget to see status + install
                the MC hook.
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
