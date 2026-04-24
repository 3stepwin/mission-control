import { NextRequest, NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { TASKBOARD_PATH } from '@/lib/taskboard'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_CONTENT_CHARS = 2000

// Strip C0 and C1 control chars except \t (kept escaped below).
function sanitize(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    // Collapse newlines so the row stays on one markdown table line.
    .replace(/\r\n|\r|\n/g, ' ')
    // Escape pipes so they don't break the markdown table.
    .replace(/\|/g, '\\|')
    .trim()
}

/**
 * POST /api/war-room/message
 * Body: { content: string }
 * Appends a distinctive 💬 row to SHARED-TASKBOARD.md so the War Room feed
 * and other HIVE agents see the operator's message.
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

  const rawContent = (body as { content?: unknown })?.content
  if (typeof rawContent !== 'string') {
    return NextResponse.json({ ok: false, error: 'content must be a string' }, { status: 400 })
  }

  const cleaned = sanitize(rawContent)
  if (!cleaned) {
    return NextResponse.json({ ok: false, error: 'content is empty' }, { status: 400 })
  }
  if (cleaned.length > MAX_CONTENT_CHARS) {
    return NextResponse.json(
      { ok: false, error: `content exceeds ${MAX_CONTENT_CHARS} chars` },
      { status: 400 }
    )
  }

  const now = new Date()
  const iso = now.toISOString()
  const date = iso.slice(0, 10) // YYYY-MM-DD
  const row = `| ${date} | 💬 garfield | war-room | ${cleaned} | war-room ${iso} |`

  try {
    // Ensure we never collide with a trailing line that has no newline.
    await fs.appendFile(TASKBOARD_PATH, `\n${row}\n`, 'utf8')
  } catch (error) {
    logger.error({ err: error }, 'POST /api/war-room/message append failed')
    return NextResponse.json({ ok: false, error: 'Failed to append row' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, rowId: iso, echo: row })
}
