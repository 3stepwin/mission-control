/**
 * /api/departments — UOS department lane summary endpoint.
 *
 * Behavior:
 *   GET — reads the local SQLite `agent_actions` table and rolls up one row
 *         per UOS department. Rows whose `department` is null/missing/unknown
 *         are bucketed into a synthetic "Unassigned" entry that is appended to
 *         the tail of the response only when non-empty.
 *
 *         For each department we return:
 *           - department           canonical UOS name (or "Unassigned")
 *           - chief_title          from UOS_CHIEF_TITLES (null for Unassigned)
 *           - owns                 from UOS_DEPARTMENT_OWNS (null for Unassigned)
 *           - total_actions        row count
 *           - status_breakdown     count per UOS status (all 7 keys present)
 *           - recent_agents        distinct agent_name values from the last 24h
 *                                  (up to 10, newest activity first)
 *           - last_activity_at     most recent row's created_at as ISO string
 *
 * Source of truth for the enums: `src/lib/uos.ts`.
 * Table definition: migration 043_uos_agent_actions in `src/lib/migrations.ts`.
 */
import { NextResponse } from 'next/server'
import { getDatabase } from '@/lib/db'
import {
  UOS_DEPARTMENTS,
  UOS_CHIEF_TITLES,
  UOS_DEPARTMENT_OWNS,
  UOS_STATUSES,
  type UOSDepartment,
  type UOSStatus,
} from '@/lib/uos'

export const dynamic = 'force-dynamic'

const UNASSIGNED = 'Unassigned' as const

export type DepartmentLaneName = UOSDepartment | typeof UNASSIGNED

export interface DepartmentLane {
  department: DepartmentLaneName
  chief_title: string | null
  owns: string | null
  total_actions: number
  status_breakdown: Record<UOSStatus, number>
  recent_agents: string[]
  last_activity_at: string | null
}

export interface DepartmentsResponse {
  departments: DepartmentLane[]
}

interface AgentActionRow {
  department: string | null
  status: string | null
  agent_name: string | null
  created_at: number | null
  timestamp: number | null
}

function emptyStatusBreakdown(): Record<UOSStatus, number> {
  const out = {} as Record<UOSStatus, number>
  for (const s of UOS_STATUSES) out[s] = 0
  return out
}

function isUOSDepartment(value: string | null): value is UOSDepartment {
  if (!value) return false
  return (UOS_DEPARTMENTS as readonly string[]).includes(value)
}

function isUOSStatus(value: string | null): value is UOSStatus {
  if (!value) return false
  return (UOS_STATUSES as readonly string[]).includes(value)
}

function toIsoSeconds(unixSeconds: number | null): string | null {
  if (unixSeconds == null || !Number.isFinite(unixSeconds)) return null
  return new Date(unixSeconds * 1000).toISOString()
}

export async function GET() {
  try {
    const db = getDatabase()

    const rows = db
      .prepare(
        `SELECT department, status, agent_name, created_at, timestamp
         FROM agent_actions`,
      )
      .all() as AgentActionRow[]

    // Per-bucket accumulator keyed by department label (or UNASSIGNED).
    interface Bucket {
      total: number
      status: Record<UOSStatus, number>
      lastActivity: number | null
      // agent_name → most recent created_at seen (to order recent_agents)
      recentAgentMostRecent: Map<string, number>
    }

    const nowSeconds = Math.floor(Date.now() / 1000)
    const dayAgoSeconds = nowSeconds - 24 * 60 * 60

    const buckets = new Map<DepartmentLaneName, Bucket>()
    function ensureBucket(key: DepartmentLaneName): Bucket {
      let b = buckets.get(key)
      if (!b) {
        b = {
          total: 0,
          status: emptyStatusBreakdown(),
          lastActivity: null,
          recentAgentMostRecent: new Map<string, number>(),
        }
        buckets.set(key, b)
      }
      return b
    }

    for (const row of rows) {
      const key: DepartmentLaneName = isUOSDepartment(row.department)
        ? row.department
        : UNASSIGNED
      const bucket = ensureBucket(key)

      bucket.total += 1

      if (isUOSStatus(row.status)) {
        bucket.status[row.status] += 1
      }

      const ts = row.created_at ?? row.timestamp ?? null
      if (ts != null) {
        if (bucket.lastActivity == null || ts > bucket.lastActivity) {
          bucket.lastActivity = ts
        }
        if (row.agent_name && ts >= dayAgoSeconds) {
          const prev = bucket.recentAgentMostRecent.get(row.agent_name)
          if (prev == null || ts > prev) {
            bucket.recentAgentMostRecent.set(row.agent_name, ts)
          }
        }
      }
    }

    function bucketToLane(name: DepartmentLaneName, b: Bucket): DepartmentLane {
      const recent_agents = Array.from(b.recentAgentMostRecent.entries())
        .sort((a, c) => c[1] - a[1])
        .slice(0, 10)
        .map(([agent]) => agent)

      const isCanonical = name !== UNASSIGNED
      return {
        department: name,
        chief_title: isCanonical ? UOS_CHIEF_TITLES[name] : null,
        owns: isCanonical ? UOS_DEPARTMENT_OWNS[name] : null,
        total_actions: b.total,
        status_breakdown: b.status,
        recent_agents,
        last_activity_at: toIsoSeconds(b.lastActivity),
      }
    }

    const departments: DepartmentLane[] = []

    // Canonical UOS order first — always emit a lane per department, even if
    // no rows exist yet, so the widget can render all 6 lanes from day one.
    for (const dept of UOS_DEPARTMENTS) {
      const bucket =
        buckets.get(dept) ?? {
          total: 0,
          status: emptyStatusBreakdown(),
          lastActivity: null,
          recentAgentMostRecent: new Map<string, number>(),
        }
      departments.push(bucketToLane(dept, bucket))
    }

    // Unassigned only when non-empty, appended to the tail.
    const unassigned = buckets.get(UNASSIGNED)
    if (unassigned && unassigned.total > 0) {
      departments.push(bucketToLane(UNASSIGNED, unassigned))
    }

    const body: DepartmentsResponse = { departments }
    return NextResponse.json(body)
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'departments read failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
