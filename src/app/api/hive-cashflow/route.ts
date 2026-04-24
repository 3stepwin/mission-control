import { NextRequest, NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { requireRole } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { readTaskboardRows, HIVE_ROOT } from '@/lib/taskboard'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const HERMES_CRON_PATH = '/Users/minihive/.hermes/cron/jobs.json'
const LEAD_OUTREACH_DB = '/Users/minihive/.openclaw/memory/lead-outreach.sqlite'
const REALTOR_AGENT_DOC = path.join(HIVE_ROOT, 'luxury-listing-machine/REALTOR-DEMO-ACTIVATION-AGENT.md')
const REALTOR_VIDEO_DIR = path.join(HIVE_ROOT, 'luxury-listing-machine/1351-cocoanut/videos')
const REALTOR_TEMPLATE = path.join(HIVE_ROOT, 'luxury-listing-machine/artus-production/lib/listings/1351-cocoanut.ts')
const REALTOR_HERO = path.join(HIVE_ROOT, 'temp_design/design_handoff_artus_listing/assets/hero_accepted.mp4')

type Tone = 'good' | 'watch' | 'bad' | 'neutral'

interface Metric {
  label: string
  value: string
  tone: Tone
}

interface Stage {
  name: string
  owner: string
  status: Tone
  detail: string
}

interface Clock {
  name: string
  status: string
  schedule: string
  lastRun?: string
  nextRun?: string
  script?: string
}

function toneForCount(count: number, target: number): Tone {
  if (count >= target) return 'good'
  if (count > 0) return 'watch'
  return 'bad'
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

function readLeadCounts() {
  const counts: Record<string, number> = {}
  try {
    const db = new Database(LEAD_OUTREACH_DB, { readonly: true, fileMustExist: true })
    try {
      for (const row of db.prepare('select state, count(*) as count from lead_pipeline group by state').all() as Array<{ state: string; count: number }>) {
        counts[`state:${row.state}`] = row.count || 0
      }
      for (const row of db.prepare("select coalesce(reply_status, 'no_reply') as status, count(*) as count from lead_pipeline group by coalesce(reply_status, 'no_reply')").all() as Array<{ status: string; count: number }>) {
        counts[`reply:${row.status}`] = row.count || 0
      }
      counts.sentToday = (db.prepare("select count(*) as count from sent_outreach where date(sent_at)=date('now')").get() as { count: number }).count || 0
      counts.sent7d = (db.prepare("select count(*) as count from sent_outreach where sent_at >= datetime('now','-7 days')").get() as { count: number }).count || 0
    } finally {
      db.close()
    }
  } catch {
    counts.unreachable = 1
  }
  return counts
}

function scheduleText(job: Record<string, any>): string {
  if (!job?.schedule) return 'manual'
  if (typeof job.schedule === 'string') return job.schedule
  return job.schedule.display || job.schedule.expr || 'scheduled'
}

async function readClocks(names: string[]): Promise<Clock[]> {
  try {
    const raw = await fs.readFile(HERMES_CRON_PATH, 'utf8')
    const parsed = JSON.parse(raw) as { jobs?: Array<Record<string, any>> } | Array<Record<string, any>>
    const jobs = Array.isArray(parsed) ? parsed : parsed.jobs || []
    return names.map((name) => {
      const job = jobs.find((candidate) => candidate.name === name)
      if (!job) return { name, status: 'missing', schedule: 'not configured' }
      return {
        name,
        status: `${job.enabled === false ? 'off' : 'on'} / ${job.last_status || 'unknown'}`,
        schedule: scheduleText(job),
        lastRun: job.last_run_at,
        nextRun: job.next_run_at,
        script: job.script || undefined,
      }
    })
  } catch {
    return names.map((name) => ({ name, status: 'unknown', schedule: 'cron unreadable' }))
  }
}

async function checkService(url: string) {
  try {
    const response = await fetch(url, { cache: 'no-store' })
    return { online: response.ok, detail: `${response.status}` }
  } catch {
    return { online: false, detail: 'no response' }
  }
}

async function readRealtorReadiness() {
  const [agentDoc, heroVideo, templateExists] = await Promise.all([
    exists(REALTOR_AGENT_DOC),
    exists(REALTOR_HERO),
    exists(REALTOR_TEMPLATE),
  ])
  const roomVideos = await fs.readdir(REALTOR_VIDEO_DIR)
    .then((files) => files.filter((file) => file.endsWith('.mp4')).length)
    .catch(() => 0)
  const template = templateExists ? await fs.readFile(REALTOR_TEMPLATE, 'utf8') : ''
  const hasPlaceholders = template.includes('[ Listing Agent ]') || template.includes('[ 000000 ]')
  return { agentDoc, heroVideo, roomVideos, hasPlaceholders }
}

export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  try {
    const [leadCounts, taskboard, realtor, rooferClocks, realtorClocks, n8n, paperclip] = await Promise.all([
      Promise.resolve(readLeadCounts()),
      readTaskboardRows(),
      readRealtorReadiness(),
      readClocks(['morning-brief', 'herald-lead-capture', 'phoenix-proof-build', 'controlled-outbound-send', 'controlled-outbound-monitor', 'steve-delivery-qa']),
      readClocks(['morning-brief', 'revenue-check', 'controlled-outbound-monitor', 'steve-delivery-qa']),
      checkService('http://127.0.0.1:5678/'),
      checkService('http://127.0.0.1:3100/'),
    ])

    const proofReady = leadCounts['state:proof_ready'] || 0
    const emailVerified = leadCounts['state:email_verified'] || 0
    const sentToday = leadCounts.sentToday || 0
    const sent7d = leadCounts.sent7d || 0
    const repliesWaiting = Object.entries(leadCounts)
      .filter(([key]) => key.startsWith('reply:') && key !== 'reply:no_reply')
      .reduce((sum, [, value]) => sum + value, 0)

    const realtorBlockers = [
      !realtor.heroVideo ? 'Hero video missing.' : '',
      realtor.roomVideos < 3 ? `Needs 3 accepted room clips; currently ${realtor.roomVideos}.` : '',
      realtor.hasPlaceholders ? '1351 demo still has listing-agent placeholders.' : '',
      !realtor.agentDoc ? 'Demo Activation Agent doc missing.' : '',
    ].filter(Boolean)

    const rooferBlockers = [
      leadCounts.unreachable ? 'Bill lead DB unreachable.' : '',
      proofReady < 10 ? `Proof-ready buffer below target: ${proofReady}/10.` : '',
      emailVerified < 10 ? `Verified lead queue below target: ${emailVerified}/10.` : '',
    ].filter(Boolean)

    const pipelines = [
      {
        id: 'realtor',
        name: 'Luxury Realtor Listing Rebuild',
        price: '$1,500',
        status: realtorBlockers.length === 0 ? 'ready' : 'watch',
        mode: 'Use flagship demo for cold outreach. Custom rebuild only after payment or warm approval.',
        proofSurface: 'https://listings.floridadigitalmarketingexperts.com/',
        dailyTarget: '5 qualified prospects, 3-5 curated sends',
        owner: 'David, Phoenix, Bill, Steve',
        nextAction: realtorBlockers.length === 0
          ? 'Activate curated realtor sends with flagship proof and buy-now/onboarding path.'
          : 'Polish 1351 proof before scaling realtor outreach.',
        metrics: [
          { label: 'Hero', value: realtor.heroVideo ? 'ready' : 'missing', tone: realtor.heroVideo ? 'good' : 'bad' },
          { label: 'Room clips', value: `${realtor.roomVideos}/3`, tone: toneForCount(realtor.roomVideos, 3) },
          { label: 'Template', value: realtor.hasPlaceholders ? 'placeholders' : 'clean', tone: realtor.hasPlaceholders ? 'watch' : 'good' },
          { label: 'Agent doc', value: realtor.agentDoc ? 'ready' : 'missing', tone: realtor.agentDoc ? 'good' : 'bad' },
        ] satisfies Metric[],
        stages: [
          { name: 'Proof demo', owner: 'Phoenix', status: realtor.roomVideos >= 3 && !realtor.hasPlaceholders ? 'good' : 'watch', detail: '1351 Cocoanut is the cold-outreach after-state.' },
          { name: 'Outreach', owner: 'Bill', status: realtor.roomVideos >= 3 ? 'good' : 'watch', detail: 'Curated sends only; pause replied lead and continue the queue.' },
          { name: 'Checkout', owner: 'Sterling', status: 'watch', detail: '$1,500 purchase starts intake, not a free custom preview.' },
          { name: 'Delivery', owner: 'Steve', status: 'watch', detail: 'Five-business-day rebuilt listing after payment and onboarding.' },
        ] satisfies Stage[],
        blockers: realtorBlockers,
        clocks: realtorClocks,
      },
      {
        id: 'roofer',
        name: 'Residential Roofer Audit',
        price: '$297 / $500',
        status: rooferBlockers.length === 0 ? 'ready' : 'watch',
        mode: 'Proof-first audit lane for Florida roofers.',
        proofSurface: 'https://floridadigitalmarketingexperts.com/audit',
        dailyTarget: '15 leads imported, 3 proofs built, 10 sends',
        owner: 'Herald, Phoenix, Bill, Steve',
        nextAction: proofReady >= 10 ? 'Keep sends running and handle replies same day.' : 'Build proof-ready queue before next send window.',
        metrics: [
          { label: 'Proof ready', value: String(proofReady), tone: toneForCount(proofReady, 10) },
          { label: 'Verified', value: String(emailVerified), tone: toneForCount(emailVerified, 10) },
          { label: 'Sent today', value: String(sentToday), tone: toneForCount(sentToday, 10) },
          { label: 'Sent 7d', value: String(sent7d), tone: sent7d > 0 ? 'good' : 'watch' },
          { label: 'Replies', value: String(repliesWaiting), tone: repliesWaiting > 0 ? 'watch' : 'good' },
        ] satisfies Metric[],
        stages: [
          { name: 'Lead capture', owner: 'Herald', status: emailVerified >= 10 ? 'good' : 'watch', detail: 'Fresh verified roofer leads feed proof build.' },
          { name: 'Proof build', owner: 'Phoenix', status: proofReady >= 10 ? 'good' : 'watch', detail: 'Scan page and proof gate before outreach.' },
          { name: 'Controlled send', owner: 'Bill', status: proofReady > 0 ? 'good' : 'bad', detail: 'AgentMail send guard prevents duplicate or unpublishable sends.' },
          { name: 'Delivery', owner: 'Steve', status: 'watch', detail: 'Paid audit goes through intake, QA, PDF delivery.' },
        ] satisfies Stage[],
        blockers: rooferBlockers,
        clocks: rooferClocks,
      },
    ]

    return NextResponse.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      services: [
        { name: 'n8n', status: n8n.online ? 'online' : 'offline', detail: n8n.detail },
        { name: 'Paperclip', status: paperclip.online ? 'online' : 'offline', detail: paperclip.online ? paperclip.detail : 'not listening on 3100' },
      ],
      pipelines,
      taskboard,
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/hive-cashflow error')
    return NextResponse.json({ ok: false, error: 'Failed to load HIVE cashflow cockpit' }, { status: 500 })
  }
}
