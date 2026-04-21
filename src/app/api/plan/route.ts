import { NextRequest, NextResponse } from 'next/server'
import { readFileSync, existsSync } from 'fs'
import { z } from 'zod'
import { requireRole } from '@/lib/auth'

export const dynamic = 'force-dynamic'

const BOARD_PATH = '/Users/minihive/HIVE-AGENTS/12-DAY-EXECUTION-BOARD.md'
const SPRINT_LENGTH_DAYS = 12

/* ---------------------------------------------------------------------------
 * Zod schema for the API response.
 * -------------------------------------------------------------------------*/

const LaneMetrics = z.object({
  name: z.string(),
  weight: z.string(),
  sends_today: z.number().nullable(),
  replies_today: z.number().nullable(),
  positive_replies_today: z.number().nullable(),
  calls_booked_today: z.number().nullable(),
  cash_collected_today: z.number().nullable(),
  proof_assets_today: z.number().nullable(),
  threshold: z.string(),
  daily_target_sends: z.string().nullable(),
})
type LaneMetrics = z.infer<typeof LaneMetrics>

const Cumulative = z.object({
  sends: z.number(),
  replies: z.number(),
  positive_replies: z.number(),
  calls_booked: z.number(),
  cash_collected: z.number(),
  proof_assets: z.number(),
})

const PlanResponse = z.object({
  sprint: z.object({
    name: z.string(),
    start_date: z.string(),
    end_date: z.string(),
    day_number: z.number(),
    total_days: z.number(),
    lanes: z.array(LaneMetrics),
    cumulative: Cumulative,
    threshold_summary: z.string(),
    log: z.array(z.string()),
    checklist_today: z.array(z.object({ done: z.boolean(), text: z.string() })),
    source_path: z.string(),
    parsed_at: z.string(),
  }),
})
export type PlanResponse = z.infer<typeof PlanResponse>

/* ---------------------------------------------------------------------------
 * Helpers.
 * -------------------------------------------------------------------------*/

function addDaysISO(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function daysBetween(startISO: string, todayISO: string): number {
  const start = new Date(startISO + 'T00:00:00Z').getTime()
  const today = new Date(todayISO + 'T00:00:00Z').getTime()
  return Math.floor((today - start) / 86_400_000)
}

function sectionBody(md: string, heading: string): string {
  // Matches "## heading" or "### heading" until next heading at same-or-higher level
  const re = new RegExp(
    `^(#{2,4})\\s+${heading.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*$([\\s\\S]*?)(?=^#{2,4}\\s|\\Z)`,
    'mi'
  )
  const m = md.match(re)
  return m ? m[2].trim() : ''
}

function extractNumber(line: string): number | null {
  // Pull the first number (possibly with a range like "3-5" -> take the first)
  const m = line.match(/(\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : null
}

function extractMetric(body: string, label: string): number | null {
  // Looks for a bullet line like "- Sends today: 5" or "Sends today: 5"
  const re = new RegExp(`${label}\\s*:?[^\\n]*`, 'i')
  const m = body.match(re)
  if (!m) return null
  return extractNumber(m[0].replace(new RegExp(label, 'i'), ''))
}

function parseChecklist(body: string): Array<{ done: boolean; text: string }> {
  const out: Array<{ done: boolean; text: string }> = []
  const lines = body.split('\n')
  for (const ln of lines) {
    const m = ln.match(/^\s*-\s+\[( |x|X)\]\s+(.*)$/)
    if (m) out.push({ done: m[1].toLowerCase() === 'x', text: m[2].trim() })
  }
  return out
}

function parseDateHeader(md: string): string | null {
  const m = md.match(/^Date:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/m)
  return m ? m[1] : null
}

function parseThresholdSummary(md: string): string {
  const outcome = sectionBody(md, 'Outcome')
  if (!outcome) return ''
  // Prefer the bulleted primary-success-path lines joined with " OR ".
  const bullets = outcome
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('-'))
    .map((l) => l.replace(/^-\s*/, '').replace(/`/g, '').trim())
  if (bullets.length) return bullets.join(' OR ')
  const firstLine = outcome.split('\n').find((l) => l.trim().length > 0)
  return firstLine ? firstLine.trim() : ''
}

function parseLane(md: string, laneHeading: string, name: string, weight: string): LaneMetrics {
  const body = sectionBody(md, laneHeading)
  const dailyTargetMatch = body.match(/Daily target:\s*`?([^`\n]+)`?/i)
  const priceMatch = body.match(/Price:\s*`?([^`\n]+)`?/i)
  return {
    name,
    weight,
    sends_today: extractMetric(body, 'Sends today'),
    replies_today: extractMetric(body, 'Replies today'),
    positive_replies_today: extractMetric(body, 'Positive replies'),
    calls_booked_today: extractMetric(body, 'Calls booked'),
    cash_collected_today: extractMetric(body, 'Cash collected'),
    proof_assets_today: extractMetric(body, 'Proof assets'),
    threshold: priceMatch ? priceMatch[1].trim() : '',
    daily_target_sends: dailyTargetMatch ? dailyTargetMatch[1].trim() : null,
  }
}

function parseLog(md: string): string[] {
  // Look for a "Progress Log" or "Log" section; fall back to empty.
  const body =
    sectionBody(md, 'Progress Log') ||
    sectionBody(md, 'Log') ||
    sectionBody(md, 'Progress log')
  if (!body) return []
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('-'))
    .map((l) => l.replace(/^-\s*/, '').trim())
    .filter(Boolean)
}

/* ---------------------------------------------------------------------------
 * GET handler.
 * -------------------------------------------------------------------------*/

export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  if (!existsSync(BOARD_PATH)) {
    return NextResponse.json(
      { error: 'execution board not found', path: BOARD_PATH },
      { status: 500 }
    )
  }

  let md: string
  try {
    md = readFileSync(BOARD_PATH, 'utf8')
  } catch (e) {
    return NextResponse.json(
      { error: `failed to read execution board: ${(e as Error).message}`, path: BOARD_PATH },
      { status: 500 }
    )
  }

  const startDate = parseDateHeader(md) ?? new Date().toISOString().slice(0, 10)
  const endDate = addDaysISO(startDate, SPRINT_LENGTH_DAYS - 1)
  const todayISO = new Date().toISOString().slice(0, 10)
  const dayNumber = Math.min(
    SPRINT_LENGTH_DAYS,
    Math.max(1, daysBetween(startDate, todayISO) + 1)
  )

  const laneA = parseLane(md, 'Offer A — Luxury Listing Rebuild', 'Lane A — Realtor', 'primary')
  const laneB = parseLane(md, 'Offer B — Home Services Audit', 'Lane B — Roofer/Home Services', 'secondary')

  const cumulative = {
    sends: (laneA.sends_today ?? 0) + (laneB.sends_today ?? 0),
    replies: (laneA.replies_today ?? 0) + (laneB.replies_today ?? 0),
    positive_replies:
      (laneA.positive_replies_today ?? 0) + (laneB.positive_replies_today ?? 0),
    calls_booked: (laneA.calls_booked_today ?? 0) + (laneB.calls_booked_today ?? 0),
    cash_collected:
      (laneA.cash_collected_today ?? 0) + (laneB.cash_collected_today ?? 0),
    proof_assets:
      (laneA.proof_assets_today ?? 0) + (laneB.proof_assets_today ?? 0),
  }

  const checklistToday = parseChecklist(sectionBody(md, 'Today\u2019s Checklist') || sectionBody(md, "Today's Checklist"))
  const log = parseLog(md).slice(-10)

  const payload: PlanResponse = {
    sprint: {
      name: '12-Day Execution Board',
      start_date: startDate,
      end_date: endDate,
      day_number: dayNumber,
      total_days: SPRINT_LENGTH_DAYS,
      lanes: [laneA, laneB],
      cumulative,
      threshold_summary: parseThresholdSummary(md),
      log,
      checklist_today: checklistToday,
      source_path: BOARD_PATH,
      parsed_at: new Date().toISOString(),
    },
  }

  const parsed = PlanResponse.safeParse(payload)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'plan payload failed validation', issues: parsed.error.issues },
      { status: 500 }
    )
  }

  return NextResponse.json(parsed.data)
}
