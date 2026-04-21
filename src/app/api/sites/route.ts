import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const SITES = [
  { name: 'OpenClaw Skillpacks', url: 'https://openclawskillpacks.com' },
  { name: 'NameItGenie', url: 'https://nameitgenie.ai' },
  { name: 'AI Fleet Shield', url: 'https://aifleetshield.com' },
]

async function checkSite(site: { name: string; url: string }) {
  const start = Date.now()
  try {
    const res = await fetch(site.url, { signal: AbortSignal.timeout(10000), redirect: 'follow' })
    const responseTime = Date.now() - start
    return {
      name: site.name,
      url: site.url,
      status_code: res.status,
      response_time_ms: responseTime,
      healthy: res.status >= 200 && res.status < 400,
    }
  } catch {
    return {
      name: site.name,
      url: site.url,
      status_code: 0,
      response_time_ms: Date.now() - start,
      healthy: false,
    }
  }
}

export async function GET() {
  const results = await Promise.all(SITES.map(checkSite))
  return NextResponse.json(results)
}
