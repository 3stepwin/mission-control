import { NextRequest, NextResponse } from 'next/server'
import Database from 'better-sqlite3'
import { requireRole } from '@/lib/auth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const N8N_DB = '/Users/minihive/.n8n/.n8n/database.sqlite'
const CACHE_TTL_MS = 30_000

interface FailedExec {
  id: number
  workflow: string | null
  status: string
  mode: string
  startedAt: string | null
  stoppedAt: string | null
  durationSec: number | null
}

interface NeverRun {
  id: string
  name: string
  active: number
  updatedAt: string
}

interface SuccessRateRow {
  workflow: string | null
  total: number
  ok: number
  fail: number
  pctSuccess: number
}

interface T10ChainRow {
  id: string
  name: string
  active: number
  recent: Array<{ id: number; status: string; startedAt: string | null }>
}

interface Payload {
  headline: {
    totalExec7d: number
    failed7d: number
    success7d: number
    activeWorkflows: number
    neverRunActives: number
    successRatePct: number
  }
  failedRecent: FailedExec[]
  neverRun: NeverRun[]
  successRate: SuccessRateRow[]
  t10Chain: T10ChainRow[]
  stripeWorkflows: Array<{ id: string; name: string; active: number; archived: number; execCount7d: number; lastStatus: string | null }>
  updatedAt: string
  source: string
}

let cache: { at: number; payload: Payload } | null = null

const T10_CHAIN_NAMES = [
  'T10-05 Inbox Triage Agent',
  'T10-06 Support Auto-reply',
  'T10-07 Inbound Sales Rep',
  'T10-08 Lead Lifecycle',
  'T10-10 Client Onboarding & Invoicing',
  'HIVE \u00b7 AgentMail Dedup Gate (call-before-send)',
  'HIVE \u00b7 n8n Health Check (error-rate alarm)',
]

function build(): Payload {
  const db = new Database(N8N_DB, { readonly: true, fileMustExist: true })
  try {
    const counts = db
      .prepare(
        "select status, count(*) as n from execution_entity where startedAt >= datetime('now','-7 days') group by status",
      )
      .all() as Array<{ status: string; n: number }>

    let totalExec = 0
    let ok = 0
    let failed = 0
    for (const r of counts) {
      totalExec += r.n
      if (r.status === 'success') ok += r.n
      if (r.status === 'error' || r.status === 'crashed' || r.status === 'canceled') failed += r.n
    }

    const stalled = (
      db
        .prepare(
          "select count(*) as n from execution_entity where finished=0 and stoppedAt is not null and stoppedAt < datetime('now','-10 minutes') and startedAt >= datetime('now','-7 days') and status not in ('error','crashed','canceled')",
        )
        .get() as { n: number }
    ).n
    failed += stalled

    const activeWorkflows = (
      db.prepare('select count(*) as n from workflow_entity where active=1 and isArchived=0').get() as { n: number }
    ).n

    const neverRunRows = db
      .prepare(
        `select w.id, w.name, w.active, w.updatedAt
         from workflow_entity w
         where w.active=1 and w.isArchived=0
           and not exists (
             select 1 from execution_entity e
             where e.workflowId=w.id and e.startedAt >= datetime('now','-7 days')
           )
         order by w.name`,
      )
      .all() as NeverRun[]

    const failedRecent = db
      .prepare(
        `select e.id, w.name as workflow, e.status, e.mode, e.startedAt, e.stoppedAt,
                cast((julianday(e.stoppedAt)-julianday(e.startedAt))*86400 as int) as durationSec
         from execution_entity e
         left join workflow_entity w on w.id=e.workflowId
         where (
           e.status in ('error','crashed','canceled')
           or (e.finished=0 and e.stoppedAt is not null and e.stoppedAt < datetime('now','-10 minutes'))
         )
         and e.startedAt >= datetime('now','-7 days')
         order by e.startedAt desc
         limit 100`,
      )
      .all() as FailedExec[]

    const successRate = db
      .prepare(
        `select w.name as workflow, count(*) as total,
                sum(case when e.status='success' then 1 else 0 end) as ok,
                sum(case when e.status in ('error','crashed','canceled') then 1 else 0 end) as fail
         from execution_entity e
         left join workflow_entity w on w.id=e.workflowId
         where e.startedAt >= datetime('now','-7 days')
         group by w.name
         order by total desc`,
      )
      .all() as Array<{ workflow: string | null; total: number; ok: number; fail: number }>

    const successRateRows: SuccessRateRow[] = successRate.map((r) => ({
      workflow: r.workflow,
      total: r.total,
      ok: r.ok,
      fail: r.fail,
      pctSuccess: r.total ? Math.round((r.ok / r.total) * 1000) / 10 : 0,
    }))

    const t10Lookup = db.prepare(
      'select id, name, active from workflow_entity where name = ? limit 1',
    )
    const recentForWf = db.prepare(
      'select id, status, startedAt from execution_entity where workflowId = ? order by startedAt desc limit 5',
    )
    const t10Chain: T10ChainRow[] = T10_CHAIN_NAMES.map((name) => {
      const wf = t10Lookup.get(name) as { id: string; name: string; active: number } | undefined
      if (!wf) return { id: '', name, active: 0, recent: [] }
      const recent = recentForWf.all(wf.id) as Array<{ id: number; status: string; startedAt: string | null }>
      return { id: wf.id, name: wf.name, active: wf.active, recent }
    })

    const stripeRows = db
      .prepare(
        `select w.id, w.name, w.active, w.isArchived as archived,
                (select count(*) from execution_entity e where e.workflowId=w.id and e.startedAt >= datetime('now','-7 days')) as execCount7d,
                (select e.status from execution_entity e where e.workflowId=w.id order by e.startedAt desc limit 1) as lastStatus
         from workflow_entity w
         where w.name like '%Stripe%' or w.name like '%stripe%' or w.name like '%checkout%' or w.name like '%purchase%'
         order by w.name`,
      )
      .all() as Array<{ id: string; name: string; active: number; archived: number; execCount7d: number; lastStatus: string | null }>

    const payload: Payload = {
      headline: {
        totalExec7d: totalExec,
        failed7d: failed,
        success7d: ok,
        activeWorkflows,
        neverRunActives: neverRunRows.length,
        successRatePct: totalExec ? Math.round((ok / totalExec) * 1000) / 10 : 0,
      },
      failedRecent,
      neverRun: neverRunRows,
      successRate: successRateRows,
      t10Chain,
      stripeWorkflows: stripeRows,
      updatedAt: new Date().toISOString(),
      source: N8N_DB,
    }
    return payload
  } finally {
    db.close()
  }
}

export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const now = Date.now()
  if (cache && now - cache.at < CACHE_TTL_MS) {
    return NextResponse.json({ ...cache.payload, cached: true })
  }

  try {
    const payload = build()
    cache = { at: now, payload }
    return NextResponse.json({ ...payload, cached: false })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: 'n8n_db_unreachable', detail: message }, { status: 503 })
  }
}
