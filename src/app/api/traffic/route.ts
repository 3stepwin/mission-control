import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const token = process.env.VERCEL_TOKEN
  const projectId = process.env.VERCEL_PROJECT_ID
  if (!token || !projectId) {
    return NextResponse.json({ error: 'VERCEL_TOKEN or VERCEL_PROJECT_ID not set' }, { status: 500 })
  }

  try {
    const now = Date.now()
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000
    const res = await fetch(
      `https://api.vercel.com/v1/web-analytics/overview?projectId=${projectId}&from=${sevenDaysAgo}&to=${now}&environment=production`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    )

    if (!res.ok) {
      const text = await res.text()
      return NextResponse.json({ error: `Vercel API error: ${res.status} ${text}` }, { status: 502 })
    }

    const data = await res.json()
    return NextResponse.json({
      pageviews_7day: data.pageViews ?? data.totalPageViews ?? 0,
      unique_visitors_7day: data.uniqueVisitors ?? data.totalUniqueVisitors ?? 0,
      raw: data,
    })
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'fetch failed' }, { status: 500 })
  }
}
