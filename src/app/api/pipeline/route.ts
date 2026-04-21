import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

async function countSupabase(url: string, key: string, table: string, filter = ''): Promise<number> {
  try {
    const qs = filter ? `?${filter}&select=id&limit=1` : '?select=id&limit=1'
    const res = await fetch(`${url}/rest/v1/${table}${qs}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' },
    })
    if (res.ok) {
      const range = res.headers.get('content-range')
      if (range) {
        const m = range.match(/\/(\d+)/)
        if (m) return parseInt(m[1], 10)
      }
    }
  } catch { /* fallback to 0 */ }
  return 0
}

export async function GET() {
  const miniUrl = process.env.MINI_HIVE_URL
  const miniKey = process.env.MINI_HIVE_KEY
  const skillsUrl = process.env.SKILLPACKS_SUPABASE_URL || 'https://cbybfuunfwlecigqysxx.supabase.co'
  const skillsKey = process.env.SKILLPACKS_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''

  // Parallel fetches for live data
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)

  const [actionsToday, skillsTotal, skillsListed, homeServices] = await Promise.all([
    miniUrl && miniKey
      ? countSupabase(miniUrl, miniKey, 'agent_actions', `result=eq.success&created_at=gte.${todayStart.toISOString()}`)
      : Promise.resolve(0),
    skillsKey ? countSupabase(skillsUrl, skillsKey, 'skills', '') : Promise.resolve(0),
    skillsKey ? countSupabase(skillsUrl, skillsKey, 'skills', 'is_listed=eq.true') : Promise.resolve(0),
    skillsKey ? countSupabase(skillsUrl, skillsKey, 'skills', 'source_type=eq.home-services') : Promise.resolve(0),
  ])

  return NextResponse.json({
    skills_qa_passed: skillsListed,
    skills_total: skillsTotal,
    wave4_leads: 0,
    wave4_target: 25,
    workflows_converted: skillsListed,
    workflows_total: skillsTotal,
    home_services: homeServices,
    actions_today: actionsToday,
    dispute_status: 'under_review',
    dispute_due_ts: 1776297599,
    larry_bot_launch: '2026-04-07',
  })
}
