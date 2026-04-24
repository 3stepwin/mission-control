import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { readTaskboardRowsNewestFirst } from '@/lib/taskboard'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const runtime = 'nodejs'

/**
 * GET /api/war-room/taskboard
 * Returns the 24 newest taskboard rows (newest first) from
 * /Users/minihive/HIVE-AGENTS/SHARED-TASKBOARD.md for the War Room live feed.
 */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  try {
    const rows = await readTaskboardRowsNewestFirst(24)
    return NextResponse.json(
      { rows, updatedAt: new Date().toISOString() },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    )
  } catch (error) {
    logger.error({ err: error }, 'GET /api/war-room/taskboard error')
    return NextResponse.json(
      { rows: [], updatedAt: new Date().toISOString(), error: 'Failed to read taskboard' },
      { status: 500 }
    )
  }
}
