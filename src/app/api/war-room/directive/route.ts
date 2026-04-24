import { NextRequest, NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { TASKBOARD_PATH } from '@/lib/taskboard'
import { SYNTHESIS_CHIEF, CHIEF_ROLES } from '@/lib/war-room-avatars'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_MESSAGE_CHARS = 1200
const PER_CHIEF_TIMEOUT_MS = 180_000
const MAX_PARALLEL = 3
const MAX_ROW_CHARS = 600
const MAX_SELECTED = 3
const HERMES_BIN = '/Users/minihive/.local/bin/hermes'
const HIVE_CHIEFS_SKILL_DIR = '/Users/minihive/.hermes/skills/hive-chiefs'
const DELIBERATIONS_LOG = '/Users/minihive/HIVE-AGENTS/war-room-deliberations.jsonl'

/**
 * Rule-based lane keyword table. Each chief owns a lane. Case-insensitive
 * whole-word match (\b boundaries). Multi-word phrases like "follow-up" or
 * "case study" are normalized by treating `-` and whitespace as word
 * separators in the input before matching.
 *
 * Clay is intentionally excluded — his lane only fires on explicit @mention.
 */
const LANE_KEYWORDS: Record<string, string[]> = {
  bill: ['email', 'emails', 'outreach', 'send', 'sends', 'reply', 'replies', 'cold', 'contact', 'contacts', 'follow up', 'followup', 'follow-up', 'sequence', 'sequences'],
  herald: ['lead', 'leads', 'list', 'lists', 'scan', 'scans', 'sourcing', 'apollo', 'gmaps', 'maps', 'contractor', 'contractors', 'scrape', 'scraper'],
  phoenix: ['proof', 'video', 'videos', 'clip', 'clips', 'demo', 'demos', 'render', 'rendering', 'screenshot', 'screenshots', 'listing', 'listings', 'realtor', 'realtors', '1351', 'cocoanut'],
  steve: ['site', 'sites', 'page', 'pages', 'deploy', 'fdme', 'storefront', 'landing', 'vercel', 'copy', 'css'],
  sterling: ['stripe', 'checkout', 'payment', 'payments', 'price', 'pricing', 'offer', 'offers', 'pack', 'packs', 'conversion', 'mrr', 'revenue'],
  mark: ['content', 'post', 'posts', 'youtube', 'tiktok', 'thumbnail', 'thumbnails', 'skit', 'skits', 'narration', 'caption', 'captions'],
  forge: ['n8n', 'workflow', 'workflows', 'cron', 'crons', 'launchd', 'plist', 'plists', 'infra', 'gateway', 'webhook', 'webhooks', 'pipeline', 'pipelines'],
  lex: ['research', 'brief', 'briefs', 'transcript', 'transcripts', 'summary', 'summaries', 'case study', 'case studies', 'niche', 'niches', 'competitor', 'competitors'],
}

const LANE_LABEL: Record<string, string> = {
  bill: 'outreach',
  herald: 'leads',
  phoenix: 'proof',
  steve: 'site',
  sterling: 'revenue',
  mark: 'content',
  forge: 'infra',
  lex: 'research',
  clay: 'social',
}

// Match the control-char sanitizer used across the War Room surface.
function sanitizeForRow(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
}

function capForRow(text: string): string {
  if (text.length <= MAX_ROW_CHARS) return text
  return text.slice(0, MAX_ROW_CHARS - 1).trimEnd() + '...'
}

/**
 * Normalize a message for keyword matching:
 *  - lower case
 *  - collapse punctuation separators (hyphens, slashes) to spaces so
 *    "follow-up" matches "follow up" and "case-study" matches "case study"
 *  - collapse whitespace
 * Result is bracketed with spaces so \b-style whole-word matches are simpler
 * via a plain .includes(` ${word} `) check when the needle is multi-word.
 */
function normalizeForMatch(raw: string): string {
  return ' ' + raw
    .toLowerCase()
    .replace(/[-_/]/g, ' ')
    .replace(/[^a-z0-9@\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() + ' '
}

/**
 * Pick 1 to MAX_SELECTED chiefs from the message using LANE_KEYWORDS.
 *
 * Returns `{ chiefs: [...], reasoning: "..." }`.
 *  - If forceChiefs is provided and non-empty, it overrides classification
 *    (capped at MAX_SELECTED, filtered to chiefs we know).
 *  - Clay only participates when an explicit `@clay` appears in the message.
 *  - If no chiefs match, returns `['david']` (governor answers directly).
 */
function classify(message: string, forceChiefs?: string[]): { chiefs: string[]; reasoning: string } {
  if (forceChiefs && forceChiefs.length > 0) {
    const known = new Set([...Object.keys(LANE_KEYWORDS), 'clay', 'david'])
    const chosen = forceChiefs
      .map((c) => c.toLowerCase().trim())
      .filter((c) => known.has(c))
      .slice(0, MAX_SELECTED)
    if (chosen.length > 0) {
      return { chiefs: chosen, reasoning: `forceChiefs override: ${chosen.join(', ')}` }
    }
  }

  const hay = normalizeForMatch(message)
  const scores: Array<{ chief: string; hits: string[] }> = []

  for (const [chief, keywords] of Object.entries(LANE_KEYWORDS)) {
    const hits: string[] = []
    for (const kw of keywords) {
      const needle = ` ${kw.toLowerCase()} `
      if (hay.includes(needle)) hits.push(kw)
    }
    if (hits.length > 0) scores.push({ chief, hits })
  }

  // Explicit @clay opt-in.
  if (/\B@clay\b/i.test(message)) {
    if (!scores.find((s) => s.chief === 'clay')) {
      scores.push({ chief: 'clay', hits: ['@clay'] })
    }
  }

  // Sort by number of distinct keyword hits, desc. Stable tie-break by the
  // original LANE_KEYWORDS insertion order (Object.entries preserves it).
  scores.sort((a, b) => b.hits.length - a.hits.length)

  if (scores.length === 0) {
    return {
      chiefs: ['david'],
      reasoning: 'no lane keywords matched, defaulting to David',
    }
  }

  const picked = scores.slice(0, MAX_SELECTED)
  const reasoning = picked
    .map((p) => `${p.chief} (${LANE_LABEL[p.chief] || p.chief}: ${p.hits.join(', ')})`)
    .join(' + ')

  return { chiefs: picked.map((p) => p.chief), reasoning }
}

/**
 * Hermes occasionally emits a tool-call JSON envelope instead of plain prose.
 * Same extractor as /deliberate — keep them in sync.
 */
function extractPlainText(raw: string): string {
  if (!raw) return ''
  let text = raw
  text = text.replace(/^\s*session_id:\s*\S+\s*/m, '').trim()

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
        params.goal,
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
      // keep raw text
    }
  }
  return text.trim()
}

function promptForChief(chief: string, message: string): string {
  const role = CHIEF_ROLES[chief] || 'HIVE chief'
  // No em-dashes: Bill's skill hard-fails on them. Use commas or periods.
  return [
    `You are ${chief.toUpperCase()} (${role}).`,
    `Garfield issued this directive to the War Room: "${message}"`,
    `Answer as ${chief.toUpperCase()} in your own voice, speaking only for your lane.`,
    `Do not debate other chiefs. State your lane response and the single next action you will take.`,
    `Output format: one short paragraph of plain English, 2 to 3 sentences, under 80 words.`,
    `No JSON. No tool calls. No preamble. No em-dashes. No hedging.`,
  ].join(' ')
}

function synthesisPromptForDavid(
  message: string,
  responses: Array<{ chief: string; text: string }>,
): string {
  const roster = responses
    .map((r) => `- ${r.chief.toUpperCase()}: ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`)
    .join('\n')
  return [
    `You are DAVID, Governor and Chief of Staff of HIVE OS.`,
    `Garfield issued this directive: "${message}"`,
    `These lane chiefs responded:`,
    roster,
    `Answer as DAVID in 2 to 3 sentences, under 80 words: one-line synthesis plus the single cross-lane action you recommend.`,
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
  message: string,
  contextResponses?: Array<{ chief: string; text: string }>,
): Promise<ChiefResult> {
  const started = Date.now()
  const isSynthesis = chief === SYNTHESIS_CHIEF
  const prompt = isSynthesis
    ? synthesisPromptForDavid(message, contextResponses || [])
    : promptForChief(chief, message)

  const args: string[] = ['chat', '-Q', '-q', prompt]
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
          logger.warn({ chief, ms, reason, stderr: String(stderr).slice(0, 500) }, 'directive chief failed')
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

async function appendDirectiveLog(entry: Record<string, unknown>): Promise<void> {
  try {
    await fs.mkdir(path.dirname(DELIBERATIONS_LOG), { recursive: true })
    await fs.appendFile(
      DELIBERATIONS_LOG,
      JSON.stringify({ kind: 'directive', ...entry }) + '\n',
      'utf8',
    )
  } catch (err) {
    logger.warn({ err }, 'appendDirectiveLog failed')
  }
}

async function chiefSkillExists(chief: string): Promise<boolean> {
  if (chief === 'david') return true // david has no skill dir, uses agent directly
  try {
    await fs.access(path.join(HIVE_CHIEFS_SKILL_DIR, `chief-${chief}`))
    return true
  } catch {
    return false
  }
}

/**
 * POST /api/war-room/directive
 * Body: { message: string, forceChiefs?: string[] }
 *
 * Smart router for Garfield's War Room directives. Instead of fanning out to
 * all 9 chiefs (slow and wrong per the 2026-04-23 directive correction),
 * classify the message and dispatch only to the 1-3 chiefs whose lane is
 * affected. David synthesizes only when 2 or more chiefs responded.
 *
 * Returns:
 *   { ok, message, selectedChiefs, reasoning, responses, errors }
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

  const messageRaw = (body as { message?: unknown })?.message
  if (typeof messageRaw !== 'string' || !messageRaw.trim()) {
    return NextResponse.json(
      { ok: false, error: 'message must be a non-empty string' },
      { status: 400 },
    )
  }
  if (messageRaw.length > MAX_MESSAGE_CHARS) {
    return NextResponse.json(
      { ok: false, error: `message exceeds ${MAX_MESSAGE_CHARS} chars` },
      { status: 400 },
    )
  }
  const message = sanitizeForRow(messageRaw)

  const forceRaw = (body as { forceChiefs?: unknown }).forceChiefs
  const forceChiefs = Array.isArray(forceRaw)
    ? forceRaw.filter((c): c is string => typeof c === 'string')
    : undefined

  const { chiefs: picked, reasoning } = classify(message, forceChiefs)

  // Filter out any chief whose skill dir is missing (do not invent). David
  // always passes the existence check.
  const selectedChiefs: string[] = []
  const skipped: string[] = []
  for (const c of picked) {
    if (await chiefSkillExists(c)) {
      selectedChiefs.push(c)
    } else {
      skipped.push(c)
    }
  }

  // If we filtered everything out, fall back to David so Garfield still gets a response.
  if (selectedChiefs.length === 0) {
    selectedChiefs.push('david')
  }

  const startedAt = new Date()
  const iso = startedAt.toISOString()

  logger.info(
    { message, selectedChiefs, reasoning, skipped },
    'directive routed',
  )

  await appendDirectiveLog({
    ts: iso,
    phase: 'route',
    message,
    selectedChiefs,
    reasoning,
    skipped,
  })

  // If the only selected chief is David (no lane match), call him directly
  // without any context responses.
  const isDavidOnly = selectedChiefs.length === 1 && selectedChiefs[0] === 'david'

  // Chiefs that are not David run in parallel (capped) and log taskboard
  // rows as they land.
  const laneChiefs = selectedChiefs.filter((c) => c !== 'david')

  async function runLaneWithLog(chief: string): Promise<ChiefResult> {
    const res = await runHermesChief(chief, message)
    const nowIso = new Date().toISOString()
    if (res.error) {
      await appendTaskboardRow(
        '⚠️',
        res.chief,
        'war-room-directive',
        `(no response ... ${res.error})`,
        nowIso,
      )
    } else {
      await appendTaskboardRow('💬', res.chief, 'war-room-directive', res.text, nowIso)
      await appendDirectiveLog({
        ts: nowIso,
        phase: 'chief',
        chief: res.chief,
        message,
        text: res.text,
        ms: res.ms,
      })
    }
    return res
  }

  const laneResults: ChiefResult[] = []
  const queue = [...laneChiefs]
  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const next = queue.shift()
      if (!next) return
      const res = await runLaneWithLog(next)
      laneResults.push(res)
    }
  }
  if (laneChiefs.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(MAX_PARALLEL, laneChiefs.length) }, () => worker()),
    )
  }

  // Direct-to-david case: invoke David as the primary responder.
  let davidResult: ChiefResult | null = null
  if (isDavidOnly) {
    davidResult = await runHermesChief('david', message)
    const nowIso = new Date().toISOString()
    if (davidResult.error) {
      await appendTaskboardRow(
        '⚠️',
        'david',
        'war-room-directive',
        `(no response ... ${davidResult.error})`,
        nowIso,
      )
    } else {
      await appendTaskboardRow('💬', 'david', 'war-room-directive', davidResult.text, nowIso)
      await appendDirectiveLog({
        ts: nowIso,
        phase: 'chief',
        chief: 'david',
        message,
        text: davidResult.text,
        ms: davidResult.ms,
      })
    }
  }

  // Synthesis: only when 2 or more lane chiefs responded successfully.
  const successfulLaneChiefs = laneResults.filter((r) => !r.error && r.text)
  let synthesis: ChiefResult | null = null
  if (!isDavidOnly && successfulLaneChiefs.length >= 2) {
    synthesis = await runHermesChief(SYNTHESIS_CHIEF, message, successfulLaneChiefs)
    const nowIso = new Date().toISOString()
    if (synthesis.error) {
      await appendTaskboardRow(
        '⚠️',
        SYNTHESIS_CHIEF,
        'war-room-directive-synthesis',
        `(no response ... ${synthesis.error})`,
        nowIso,
      )
    } else {
      await appendTaskboardRow(
        '💬',
        SYNTHESIS_CHIEF,
        'war-room-directive-synthesis',
        synthesis.text,
        nowIso,
      )
      await appendDirectiveLog({
        ts: nowIso,
        phase: 'synthesis',
        chief: SYNTHESIS_CHIEF,
        message,
        text: synthesis.text,
        ms: synthesis.ms,
      })
    }
  }

  const allResults: ChiefResult[] = [
    ...laneResults,
    ...(davidResult ? [davidResult] : []),
    ...(synthesis ? [synthesis] : []),
  ]
  const responses = allResults
    .filter((r) => !r.error && r.text)
    .map((r) => ({ chief: r.chief, text: r.text, ms: r.ms }))
  const errors = allResults
    .filter((r) => r.error)
    .map((r) => ({ chief: r.chief, reason: r.error }))

  return NextResponse.json({
    ok: true,
    message,
    selectedChiefs,
    reasoning,
    skipped,
    startedAt: iso,
    responses,
    errors,
  })
}
