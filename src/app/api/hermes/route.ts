import { NextRequest, NextResponse } from 'next/server'
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { requireRole } from '@/lib/auth'
import { config } from '@/lib/config'
import { isHermesInstalled, isHermesGatewayRunning, scanHermesSessions } from '@/lib/hermes-sessions'
import { getHermesTasks } from '@/lib/hermes-tasks'
import { getHermesMemory } from '@/lib/hermes-memory'
import { logger } from '@/lib/logger'

const HERMES_HOME = join(config.homeDir, '.hermes')
const HOOK_DIR = join(HERMES_HOME, 'hooks', 'mission-control')

/**
 * Probe the OpenAI shim gateway (hermes_openai_shim.py) to see if it's up.
 * Defaults to http://127.0.0.1:8642 — override with HERMES_SHIM_URL.
 * Returns null if unreachable; a small shape if the /health endpoint answers.
 */
async function probeHermesShim(): Promise<
  { url: string; ok: boolean; port?: number; hermes_bin?: string; sessions?: Record<string, string>; error?: string } | null
> {
  const url = process.env.HERMES_SHIM_URL?.trim() || 'http://127.0.0.1:8642'
  const healthUrl = `${url.replace(/\/$/, '')}/health`
  const controller = new AbortController()
  const t = setTimeout(() => controller.abort(), 1500)
  try {
    const res = await fetch(healthUrl, { signal: controller.signal, cache: 'no-store' })
    clearTimeout(t)
    if (!res.ok) return { url, ok: false, error: `HTTP ${res.status}` }
    const json = (await res.json()) as {
      ok?: boolean
      port?: number
      hermes_bin?: string
      sessions?: Record<string, string>
    }
    return { url, ok: json.ok === true, port: json.port, hermes_bin: json.hermes_bin, sessions: json.sessions }
  } catch (err: any) {
    clearTimeout(t)
    return { url, ok: false, error: err?.message ?? 'unreachable' }
  }
}

export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  try {
    const installed = isHermesInstalled()
    const gatewayRunning = installed ? isHermesGatewayRunning() : false
    const hookInstalled = existsSync(join(HOOK_DIR, 'HOOK.yaml'))
    const activeSessions = installed ? scanHermesSessions(50).filter(s => s.isActive).length : 0

    const cronJobCount = installed ? getHermesTasks().cronJobs.length : 0
    const memoryEntries = installed ? getHermesMemory().agentMemoryEntries : 0

    // Parallel probe of the OpenAI shim — non-blocking for the rest.
    const shim = await probeHermesShim()

    return NextResponse.json({
      installed,
      gatewayRunning,
      hookInstalled,
      activeSessions,
      cronJobCount,
      memoryEntries,
      hookDir: HOOK_DIR,
      shim,
    })
  } catch (err) {
    logger.error({ err }, 'Hermes status check failed')
    return NextResponse.json({ error: 'Failed to check hermes status' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'admin')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  try {
    const body = await request.json()
    const { action } = body

    if (action === 'install-hook') {
      if (!isHermesInstalled()) {
        return NextResponse.json({ error: 'Hermes is not installed (~/.hermes/ not found)' }, { status: 400 })
      }

      mkdirSync(HOOK_DIR, { recursive: true })

      // Write HOOK.yaml
      writeFileSync(join(HOOK_DIR, 'HOOK.yaml'), HOOK_YAML, 'utf8')

      // Write handler.py
      writeFileSync(join(HOOK_DIR, 'handler.py'), HANDLER_PY, 'utf8')

      logger.info('Installed Mission Control hook for Hermes Agent')
      return NextResponse.json({ success: true, message: 'Hook installed', hookDir: HOOK_DIR })
    }

    if (action === 'uninstall-hook') {
      if (existsSync(HOOK_DIR)) {
        rmSync(HOOK_DIR, { recursive: true, force: true })
      }

      logger.info('Uninstalled Mission Control hook for Hermes Agent')
      return NextResponse.json({ success: true, message: 'Hook uninstalled' })
    }

    return NextResponse.json({ error: 'Invalid action. Must be: install-hook, uninstall-hook' }, { status: 400 })
  } catch (err: any) {
    logger.error({ err }, 'Hermes hook management failed')
    return NextResponse.json({ error: err.message || 'Hook operation failed' }, { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// Hook file contents
// ---------------------------------------------------------------------------

const HOOK_YAML = `name: mission-control
description: Reports Hermes agent telemetry to Mission Control (UOS /api/agent-actions)
version: "2.0"
events:
  - agent:start
  - agent:end
  - session:start
  - session:end
  - tool:call
`

const HANDLER_PY = `"""
Mission Control hook for Hermes Agent — canonical UOS version.

Posts every Hermes lifecycle event to Mission Control's canonical
/api/agent-actions endpoint using the 17-field UOS Agent Activity Log schema.

Configuration (via ~/.hermes/.env or environment):
  MC_URL                - Mission Control base URL (default: http://localhost:3000)
  MC_AGENT_ACTIONS_URL  - Explicit override for the endpoint URL
  MC_API_KEY            - Bearer token for authentication (optional)
  MC_DEPARTMENT         - UOS department this runtime reports under (default: Product)

Fire-and-forget — a 2.0s timeout means this NEVER blocks a Hermes agent run.
"""

import os
import logging
from datetime import datetime, timezone

logger = logging.getLogger("hooks.mission-control")

MC_URL = os.environ.get("MC_URL", "http://localhost:3000")
MC_ENDPOINT = os.environ.get(
    "MC_AGENT_ACTIONS_URL",
    f"{MC_URL.rstrip('/')}/api/agent-actions",
)
MC_API_KEY = os.environ.get("MC_API_KEY", "")
MC_DEPARTMENT = os.environ.get("MC_DEPARTMENT", "Product")


def _headers():
    h = {"Content-Type": "application/json"}
    if MC_API_KEY:
        h["Authorization"] = f"Bearer {MC_API_KEY}"
    return h


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_action(event_name: str, payload: dict) -> dict:
    """Map a Hermes event into the canonical 17-field UOS agent_actions row."""
    agent_name = payload.get("agent_name") or payload.get("user_id") or "hermes"
    session_id = payload.get("session_id") or payload.get("id") or ""
    model = payload.get("model") or ""
    tool_name = payload.get("tool_name") or ""
    source = payload.get("source") or "hermes-gateway"

    # Map event → UOS task + status
    if event_name == "agent:start":
        task = f"Agent run started: {agent_name}"
        status = "in_progress"
        why = payload.get("prompt") or payload.get("why") or "Hermes agent invocation"
    elif event_name == "agent:end":
        task = f"Agent run ended: {agent_name}"
        status = "completed" if payload.get("ok", True) else "failed"
        why = payload.get("reason") or "Run ended"
    elif event_name == "session:start":
        task = f"Session started ({source})"
        status = "in_progress"
        why = payload.get("title") or "New Hermes session"
    elif event_name == "session:end":
        task = f"Session ended ({source})"
        status = "completed"
        why = payload.get("summary") or "Session closed"
    elif event_name == "tool:call":
        task = f"Tool call: {tool_name}"
        status = "in_progress"
        why = payload.get("reason") or f"Invoked {tool_name}"
    else:
        task = f"Hermes event: {event_name}"
        status = "in_progress"
        why = str(payload)[:240]

    return {
        "agent_name": agent_name,
        "role": "Worker",
        "department": MC_DEPARTMENT,
        "platform": "hermes",
        "task": task,
        "why": why,
        "input_trigger": event_name,
        "actions_taken": [event_name],
        "output_produced": payload.get("output") or None,
        "result": payload.get("result") or None,
        "evidence_artifact": [session_id] if session_id else None,
        "status": status,
        "kpi_affected": None,
        "issues": payload.get("error") or None,
        "next_step": None,
        "handoff_to": None,
        "source_session": session_id or f"hermes-{event_name}",
        "timestamp": _iso_now(),
        "_meta": {"model": model, "source": source},
    }


async def handle_event(event_name: str, payload: dict) -> None:
    """
    Called by the Hermes hook registry on matching events.
    Fire-and-forget with a short timeout — NEVER blocks the agent.
    """
    try:
        import httpx
    except ImportError:
        logger.debug("httpx not available, skipping MC telemetry")
        return

    action = _build_action(event_name, payload)
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            r = await client.post(MC_ENDPOINT, json=action, headers=_headers())
            if r.status_code >= 400:
                logger.debug("MC hook non-2xx (%s): %s", r.status_code, r.text[:200])
    except Exception as exc:
        logger.debug("MC hook error (%s): %s", event_name, exc)
`

export const dynamic = 'force-dynamic'
