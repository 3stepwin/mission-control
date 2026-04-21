import { NextResponse } from 'next/server'
import { getDatabase } from '@/lib/db'
import { logger } from '@/lib/logger'
import {
  UOS_HIERARCHY_LEVELS,
  UOS_STATIC_HIERARCHY_ROOT,
  normalizeHierarchyLevel,
  type UOSHierarchyLevel,
} from '@/lib/uos'

/**
 * GET /api/hierarchy
 *
 * Returns the 5-level UOS org chart derived from the `agents` table.
 *
 * Response shape:
 *   {
 *     root:    HierarchyNodeVM[],                // always UOS_STATIC_HIERARCHY_ROOT (Owner + Governor)
 *     levels:  Record<UOSHierarchyLevel, AgentRowVM[]>, // agents bucketed by canonical level
 *     unknown: AgentRowVM[],                     // agents whose hierarchy_level could not be parsed
 *   }
 */

interface AgentRowVM {
  name: string
  role: string
  department: string | null
  hierarchy_level: UOSHierarchyLevel | null
  reports_to: string | null
  platform: string | null
}

interface AgentRow {
  name: string | null
  role: string | null
  department: string | null
  hierarchy_level: string | null
  reports_to: string | null
  platform: string | null
}

export async function GET() {
  try {
    const db = getDatabase()

    const rows = db
      .prepare(
        `SELECT name, role, department, hierarchy_level, reports_to, platform
         FROM agents`,
      )
      .all() as AgentRow[]

    // Initialize one bucket per canonical UOS hierarchy level.
    const levels = Object.fromEntries(
      UOS_HIERARCHY_LEVELS.map((lvl) => [lvl, [] as AgentRowVM[]]),
    ) as Record<UOSHierarchyLevel, AgentRowVM[]>

    const unknown: AgentRowVM[] = []

    for (const row of rows) {
      const canonical = normalizeHierarchyLevel(row.hierarchy_level)
      const vm: AgentRowVM = {
        name: row.name ?? '',
        role: row.role ?? '',
        department: row.department ?? null,
        hierarchy_level: canonical,
        reports_to: row.reports_to ?? null,
        platform: row.platform ?? null,
      }
      if (canonical) {
        levels[canonical].push(vm)
      } else {
        unknown.push(vm)
      }
    }

    return NextResponse.json({
      root: UOS_STATIC_HIERARCHY_ROOT,
      levels,
      unknown,
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/hierarchy error')
    return NextResponse.json(
      { error: 'Failed to load hierarchy' },
      { status: 500 },
    )
  }
}
