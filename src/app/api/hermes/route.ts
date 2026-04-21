import { NextRequest, NextResponse } from 'next/server'
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { requireRole } from '@/lib/auth'
import { config } from '@/lib/config'
import { isHermesInstalled, isHermesGatewayRunning, scanHermesSessions } from '@/lib/hermes-sessions'
import { getHermesTasks } from '@/lib/hermes-tasks'
import { getHermesMemory } from '@/lib/hermes-memory'
import { logger } from '@/lib/logger'

// In Docker, HOME=/nonexistent — check dataDir first, then homeDir
import { resolve } from 'node:path'
const dataDir = resolve(config.dataDir || '.data')
const homeDir = config.homeDir || ''
const HERMES_HOME = existsSync(join(dataDir, '.hermes'))
  ? join(dataDir, '.hermes')
  : existsSync(join(homeDir, '.hermes'))
    ? join(homeDir, '.hermes')
    : join(dataDir, '.hermes') // default to dataDir for new installs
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

function stripAnsiAndControl(input: string): string {
  return input
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u009b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

function extractDeviceAuth(output: string): { cleanOutput: string; deviceUrl: string | null; userCode: string | null } {
  const cleanOutput = stripAnsiAndControl(output).replace(/\r/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const deviceUrl = cleanOutput.match(/https?:\/\/[^\s)]+/i)?.[0] || null
  const userCode =
    cleanOutput.match(/(?:code|user code|device code)\s*[:=]\s*([A-Z0-9-]{4,})/i)?.[1]
    || cleanOutput.match(/\b[A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+\b/)?.[0]
    || null
  return { cleanOutput, deviceUrl, userCode }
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

    if (action === 'set-env') {
      const { key, value } = body
      if (!key || typeof key !== 'string' || !value || typeof value !== 'string') {
        return NextResponse.json({ error: 'key and value are required' }, { status: 400 })
      }
      // Only allow known env var keys
      const ALLOWED_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NOUS_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY']
      if (!ALLOWED_KEYS.includes(key)) {
        return NextResponse.json({ error: `Key must be one of: ${ALLOWED_KEYS.join(', ')}` }, { status: 400 })
      }

      const envPath = join(HERMES_HOME, '.env')
      let envContent = ''
      try { envContent = require('node:fs').readFileSync(envPath, 'utf8') } catch { /* new file */ }

      // Replace existing key or append
      const regex = new RegExp(`^${key}=.*$`, 'm')
      if (regex.test(envContent)) {
        envContent = envContent.replace(regex, `${key}=${value}`)
      } else {
        envContent = envContent.trimEnd() + `\n${key}=${value}\n`
      }

      writeFileSync(envPath, envContent, 'utf8')
      logger.info({ key }, 'Hermes env var set via setup wizard')
      return NextResponse.json({ success: true })
    }

    if (action === 'set-soul') {
      const { content } = body
      if (typeof content !== 'string') {
        return NextResponse.json({ error: 'content is required' }, { status: 400 })
      }

      const soulPath = join(HERMES_HOME, 'SOUL.md')
      writeFileSync(soulPath, content, 'utf8')
      logger.info('Hermes SOUL.md updated via setup wizard')
      return NextResponse.json({ success: true })
    }

    if (action === 'run-oauth-model') {
      const { model, provider, authMethod } = body
      const hermesBin = join(HERMES_HOME, 'hermes-agent', 'venv', 'bin', 'hermes')
      const bin = existsSync(hermesBin) ? hermesBin : 'hermes'
      const HOME_DIR = existsSync(join(dataDir, '.hermes')) ? dataDir : homeDir
      const baseEnv = {
        ...process.env,
        HOME: HOME_DIR,
        PATH: `${join(dataDir, '.local', 'bin')}:${process.env.PATH || ''}`,
      }

      try {
        const { runCommand } = require('@/lib/command')

        const requestedProvider = typeof provider === 'string' && provider.trim() ? provider.trim() : 'openai-codex'
        const providerForOAuth = requestedProvider === 'openai' ? 'openai-codex' : requestedProvider
        const requestedAuthMethod = typeof authMethod === 'string' ? authMethod.trim().toLowerCase() : 'device_code'
        if (requestedAuthMethod !== 'device_code') {
          return NextResponse.json({ success: false, error: `Unsupported OAuth auth method: ${requestedAuthMethod}` }, { status: 400 })
        }

        // Ensure provider/model are preselected before invoking device-code auth.
        await runCommand(bin, ['config', 'set', 'model.provider', providerForOAuth], {
          timeoutMs: 15_000,
          env: {
            ...baseEnv,
            HERMES_NONINTERACTIVE: '1',
            CI: '1',
          },
        })

        if (typeof model === 'string' && model.trim()) {
          await runCommand(bin, ['config', 'set', 'model.default', model.trim()], {
            timeoutMs: 15_000,
            env: {
              ...baseEnv,
              HERMES_NONINTERACTIVE: '1',
              CI: '1',
            },
          })
        }

        // Run OAuth/device-code flow inside a PTY so interactive prompts/device codes are emitted.
        const nodePty = await import('node-pty')
        const ptySpawn = nodePty.spawn || (nodePty as any).default?.spawn
        if (!ptySpawn) throw new Error('node-pty spawn unavailable')

        const oauthResult: { code: number; output: string } = await new Promise((resolve) => {
          let output = ''
          let done = false

          const pty = ptySpawn(bin, ['model'], {
            name: 'xterm-256color',
            cols: 120,
            rows: 30,
            cwd: HOME_DIR || process.cwd(),
            env: {
              ...baseEnv,
              TERM: 'xterm-256color',
            } as Record<string, string>,
          })

          const autoInputDelays = [250, 900, 1800]
          autoInputDelays.forEach((delayMs) => {
            setTimeout(() => {
              if (done) return
              try { pty.write('\r') } catch { /* ignore */ }
            }, delayMs)
          })

          const timeout = setTimeout(() => {
            if (done) return
            done = true
            try { pty.kill() } catch { /* ignore */ }
            resolve({ code: 124, output: output.trim() })
          }, 300_000)

          pty.onData((data: string) => {
            output += data
            if (output.length > 50_000) output = output.slice(-50_000)
          })

          pty.onExit(({ exitCode }: { exitCode: number }) => {
            if (done) return
            done = true
            clearTimeout(timeout)
            resolve({ code: exitCode ?? 1, output: output.trim() })
          })
        })

        const parsed = extractDeviceAuth(oauthResult.output)
        const success = oauthResult.code === 0

        return NextResponse.json({
          success,
          output: parsed.cleanOutput || (success ? 'Authentication complete.' : ''),
          code: oauthResult.code,
          deviceUrl: parsed.deviceUrl,
          userCode: parsed.userCode,
        })
      } catch (err: any) {
        const parsed = extractDeviceAuth((err?.stdout || '') + '\n' + (err?.stderr || ''))
        return NextResponse.json({
          success: false,
          error: err?.message || 'OAuth command failed',
          output: parsed.cleanOutput,
          deviceUrl: parsed.deviceUrl,
          userCode: parsed.userCode,
        })
      }
    }

    if (action === 'run-command') {
      const { command } = body
      if (!command || typeof command !== 'string') {
        return NextResponse.json({ error: 'command is required' }, { status: 400 })
      }

      // Only allow hermes commands for security
      const trimmed = command.trim()
      if (!trimmed.startsWith('hermes')) {
        return NextResponse.json({ error: 'Only hermes commands are allowed' }, { status: 400 })
      }

      // Parse command into binary + args
      const parts = trimmed.split(/\s+/)
      const hermesBin = join(HERMES_HOME, 'hermes-agent', 'venv', 'bin', 'hermes')
      const bin = existsSync(hermesBin) ? hermesBin : parts[0]
      const args = parts.slice(1)

      // Add --non-interactive flags for commands that might prompt
      const env = {
        ...process.env,
        HOME: existsSync(join(dataDir, '.hermes')) ? dataDir : homeDir,
        HERMES_NONINTERACTIVE: '1',
        CI: '1',
        PATH: `${join(dataDir, '.local', 'bin')}:${process.env.PATH || ''}`,
      }

      try {
        const { runCommand } = require('@/lib/command')
        const result = await runCommand(bin, args, {
          timeoutMs: 30_000,
          env,
        })
        return NextResponse.json({
          success: result.code === 0,
          output: (result.stdout + '\n' + result.stderr).trim(),
          code: result.code,
        })
      } catch (err: any) {
        return NextResponse.json({
          success: false,
          error: err?.message || 'Command failed',
          output: (err?.stdout || '') + '\n' + (err?.stderr || ''),
        })
      }
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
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


# TODO: review upstream change -- origin/main renamed this to "handle(event_name, payload)".
# Fork keeps "handle_event" because HIVE's Hermes hook registry dispatches by that name.
# If upstream Hermes hook loader now expects "handle", add a "handle = handle_event" alias below.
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
