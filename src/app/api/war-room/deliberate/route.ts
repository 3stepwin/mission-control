import { NextRequest, NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { TASKBOARD_PATH } from '@/lib/taskboard'
import {
  DELIBERATION_CHIEFS,
  SYNTHESIS_CHIEF,
  CHIEF_ROLES,
} from '@/lib/war-room-avatars'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_TOPIC_CHARS = 1200
// Hermes cold-start + local Ollama is observed at ~90-130s per chief on this
// Mac when multiple instances race. Give each chief 180s so a cold Python +
// Ollama load doesn't starve the response.
const PER_CHIEF_TIMEOUT_MS = 180_000
// Cap concurrent hermes invocations — too many at once starves Ollama and
// creates a thundering herd of Python cold-starts. Observed optimum is 3
// (allows all 9 chiefs to finish in ~5-6 minutes without starving Ollama).
const MAX_PARALLEL = 3
const MAX_ROW_CHARS = 600
const HERMES_BIN = '/Users/minihive/.local/bin/hermes'
const HIVE_CHIEFS_SKILL_DIR = '/Users/minihive/.hermes/skills/hive-chiefs'
const DELIBERATIONS_LOG = '/Users/minihive/HIVE-AGENTS/war-room-deliberations.jsonl'

// Match the control-char sanitizer used in /api/war-room/message.
function sanitizeForRow(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
}

/**
 * Hermes occasionally emits a tool-call JSON envelope instead of plain prose
 * (e.g. `{"name":"phoenix","parameters":{"prompt":"..."}}`). Extract the
 * human-readable chunk if that happens, otherwise return the trimmed text.
 * Also strips the `session_id: ...` prefix hermes prints in -Q mode.
 */
function extractPlainText(raw: string): string {
  if (!raw) return ''
  let text = raw

  // Drop session_id line(s) and leading blank lines.
  text = text.replace(/^\s*session_id:\s*\S+\s*/m, '').trim()

  // If the output looks like a JSON object, try to pull a useful field out.
  const trimmed = text.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const params = (parsed.parameters ?? parsed.arguments ?? {}) as Record<string, unknown>
      const candidates = [
        params.reply,
        params.response,
        params.answer,
        params.text,
        params.message,
        params.goal, // phoenix tool envelope sometimes puts the stance here
        params.context,
        params.prompt,
        parsed.reply,
        parsed.response,
        parsed.answer,
        parsed.text,
      ].filter((v): v is string => typeof v === 'string' && v.length > 0)
      if (candidates.length > 0) {
        text = candidates[0]
      } else {
        // No known field — flatten every string leaf value so the taskboard
        // at least shows SOMETHING instead of the raw JSON envelope.
        const leaves: string[] = []
        const walk = (v: unknown): void => {
          if (typeof v === 'string') leaves.push(v)
          else if (v && typeof v === 'object') {
            for (const child of Object.values(v as Record<string, unknown>)) walk(child)
          }
        }
        walk(parsed)
        if (leaves.length > 0) text = leaves.join(' | ')
      }
    } catch {
      // Fall through — keep raw text below.
    }
  }

  return text.trim()
}

/**
 * Truncate a response to `MAX_ROW_CHARS`, appending an ellipsis so the
 * taskboard row stays readable.
 */
function capForRow(text: string): string {
  if (text.length <= MAX_ROW_CHARS) return text
  return text.slice(0, MAX_ROW_CHARS - 1).trimEnd() + '…'
}

function promptForChief(chief: string, topic: string): string {
  const role = CHIEF_ROLES[chief] || 'HIVE chief'
  // IMPORTANT: do NOT use em-dashes in this prompt — Bill's chief skill hard-fails
  // any task containing em-dashes. Use commas or periods.
  return [
    `You are ${chief.toUpperCase()} (${role}).`,
    `Garfield asked the War Room: "${topic}"`,
    `Answer as ${chief.toUpperCase()} in your own voice.`,
    `Output format: one short paragraph of plain English, 2 to 3 sentences, under 80 words.`,
    `No JSON. No tool calls. No preamble. No em-dashes. No hedging. State your opinion clearly, even if you disagree with the other chiefs.`,
  ].join(' ')
}

function synthesisPromptForDavid(topic: string, responses: Array<{ chief: string; text: string }>): string {
  const roster = responses
    .map((r) => `- ${r.chief.toUpperCase()}: ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`)
    .join('\n')
  return [
    `You are DAVID, Governor and Chief of Staff of HIVE OS.`,
    `Garfield asked: "${topic}"`,
    `Chiefs weighed in:`,
    roster,
    `Answer as DAVID in 2 to 3 sentences, under 80 words: synthesis plus the single next action you recommend.`,
    `No JSON. No tool calls. No em-dashes. No hedging.`,
  ].join('\n')
}

interface ChiefResult {
  chief: string
  text: string
  ms: number
  error?: string
}

async function runHermesChief(
  chief: string,
  topic: string,
  contextResponses?: Array<{ chief: string; text: string }>,
): Promise<ChiefResult> {
  const started = Date.now()
  const isSynthesis = chief === SYNTHESIS_CHIEF
  const prompt = isSynthesis
    ? synthesisPromptForDavid(topic, contextResponses || [])
    : promptForChief(chief, topic)

  const args: string[] = ['chat', '-Q', '-q', prompt]
  // David doesn't have his own chief-* skill — skip the --skills flag for him.
  if (!isSynthesis) {
    args.push('--skills', `chief-${chief}`)
  }

  return new Promise<ChiefResult>((resolve) => {
    const child = execFile(
      HERMES_BIN,
      args,
      {
        timeout: PER_CHIEF_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, PATH: `/Users/minihive/.local/bin:${process.env.PATH || ''}` },
      },
      (error, stdout, stderr) => {
        const ms = Date.now() - started
        if (error) {
          const reason = error.killed
            ? 'timeout'
            : (error as NodeJS.ErrnoException).code || error.message
          logger.warn({ chief, ms, reason, stderr: String(stderr).slice(0, 500) }, 'deliberate chief failed')
          resolve({ chief, text: '', ms, error: String(reason).slice(0, 200) })
          return
        }
        const plain = extractPlainText(String(stdout || ''))
        if (!plain) {
          resolve({ chief, text: '', ms, error: 'empty response' })
          return
        }
        resolve({ chief, text: plain, ms })
      },
    )
    // Safety unref — don't hold event loop if Next cancels us.
    child.on('error', () => {
      /* handled in callback */
    })
  })
}

async function appendTaskboardRow(
  status: '💬' | '⚠️',
  chief: string,
  task: string,
  oneLine: string,
  iso: string,
): Promise<void> {
  const date = iso.slice(0, 10)
  const safe = sanitizeForRow(capForRow(oneLine))
  const row = `| ${date} | ${status} ${chief} | ${task} | ${safe} | war-room-${iso} |`
  try {
    await fs.appendFile(TASKBOARD_PATH, `\n${row}\n`, 'utf8')
  } catch (err) {
    logger.error({ err, chief }, 'appendTaskboardRow failed')
  }
}

async function appendDeliberationsLog(entry: Record<string, unknown>): Promise<void> {
  try {
    await fs.mkdir(path.dirname(DELIBERATIONS_LOG), { recursive: true })
    await fs.appendFile(DELIBERATIONS_LOG, JSON.stringify(entry) + '\n', 'utf8')
  } catch (err) {
    logger.warn({ err }, 'appendDeliberationsLog failed')
  }
}

async function chiefSkillExists(chief: string): Promise<boolean> {
  try {
    await fs.access(path.join(HIVE_CHIEFS_SKILL_DIR, `chief-${chief}`))
    return true
  } catch {
    return false
  }
}

/**
 * POST /api/war-room/deliberate
 * Body: { topic: string, chiefs?: string[] }
 *
 * Fans out the topic to every chief (default: 9 chiefs from
 * DELIBERATION_CHIEFS), collects their responses in parallel, appends one
 * taskboard row per chief so the War Room feed renders them, calls David
 * last with the other responses as context, and returns
 *   { ok, topic, responses: [{chief, text, ms}], errors: [{chief, reason}] }.
 *
 * Full text is preserved in /Users/minihive/HIVE-AGENTS/war-room-deliberations.jsonl
 * (row text is capped to ~600 chars for taskboard readability).
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
  }

  const topicRaw = (body as { topic?: unknown })?.topic
  if (typeof topicRaw !== 'string' || !topicRaw.trim()) {
    return NextResponse.json({ ok: false, error: 'topic must be a non-empty string' }, { status: 400 })
  }
  if (topicRaw.length > MAX_TOPIC_CHARS) {
    return NextResponse.json(
      { ok: false, error: `topic exceeds ${MAX_TOPIC_CHARS} chars` },
      { status: 400 },
    )
  }
  const topic = sanitizeForRow(topicRaw)

  // Resolve chief list. Keep the canonical order + filter to 9 max.
  const requested = Array.isArray((body as { chiefs?: unknown }).chiefs)
    ? ((body as { chiefs?: string[] }).chiefs || []).filter((c) => typeof c === 'string')
    : null
  const wanted = (requested && requested.length > 0
    ? requested
    : [...DELIBERATION_CHIEFS]
  ).map((c) => c.toLowerCase().trim()).filter(Boolean)

  // Filter out chiefs that don't have a skill directory (do NOT invent).
  const available: string[] = []
  const skipped: string[] = []
  for (const c of wanted.slice(0, 9)) {
    if (c === SYNTHESIS_CHIEF) continue // David is always last, skill-less
    if (await chiefSkillExists(c)) {
      available.push(c)
    } else {
      skipped.push(c)
    }
  }

  const startedAt = new Date()
  const iso = startedAt.toISOString()

  // Run each chief in parallel, capped at MAX_PARALLEL to avoid Ollama
  // thrash. As each chief completes we immediately write a taskboard row
  // (the UI picks it up via the 2s /api/war-room/taskboard poll).
  async function runOneWithLog(chief: string): Promise<ChiefResult> {
    const res = await runHermesChief(chief, topic)
    const nowIso = new Date().toISOString()
    if (res.error) {
      await appendTaskboardRow('⚠️', res.chief, 'war-room-deliberation', `(no response — ${res.error})`, nowIso)
    } else {
      await appendTaskboardRow('💬', res.chief, 'war-room-deliberation', res.text, nowIso)
      await appendDeliberationsLog({
        ts: nowIso,
        topic,
        chief: res.chief,
        text: res.text,
        ms: res.ms,
        phase: 'chief',
      })
    }
    return res
  }

  // Simple concurrency semaphore.
  const realChiefResults: ChiefResult[] = []
  const queue = [...available]
  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const next = queue.shift()
      if (!next) return
      const res = await runOneWithLog(next)
      realChiefResults.push(res)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL, available.length) }, () => worker()),
  )

  // Call David last with the context of the chiefs who answered.
  const successfulChiefs = realChiefResults.filter((r) => !r.error && r.text)
  const davidStart = Date.now()
  const davidResult = await runHermesChief(SYNTHESIS_CHIEF, topic, successfulChiefs)
  const davidIso = new Date().toISOString()
  if (davidResult.error) {
    await appendTaskboardRow(
      '⚠️',
      SYNTHESIS_CHIEF,
      'war-room-synthesis',
      `(no response — ${davidResult.error})`,
      davidIso,
    )
  } else {
    await appendTaskboardRow('💬', SYNTHESIS_CHIEF, 'war-room-synthesis', davidResult.text, davidIso)
    await appendDeliberationsLog({
      ts: davidIso,
      topic,
      chief: SYNTHESIS_CHIEF,
      text: davidResult.text,
      ms: davidResult.ms,
      phase: 'synthesis',
    })
  }
  logger.info({ topic, david_ms: Date.now() - davidStart, chiefs: successfulChiefs.length }, 'deliberate complete')

  const responses = [...realChiefResults, davidResult].filter((r) => !r.error)
  const errors = [...realChiefResults, davidResult]
    .filter((r) => r.error)
    .map((r) => ({ chief: r.chief, reason: r.error }))

  return NextResponse.json({
    ok: true,
    topic,
    startedAt: iso,
    skipped, // chiefs requested but missing a skill directory
    responses: responses.map((r) => ({ chief: r.chief, text: r.text, ms: r.ms })),
    errors,
  })
}
