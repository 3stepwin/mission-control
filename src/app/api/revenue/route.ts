import { NextResponse } from 'next/server'
import Stripe from 'stripe'

export const dynamic = 'force-dynamic'

// Shape the revenue-goal widget consumes. Keep this in sync with
// src/components/dashboard/widgets/revenue-goal-widget.tsx.
interface RevenueResponse {
  allTime: number
  month: number
  today: number
  yesterday: number
  sevenDay: number
  goal: number
  remaining: number
  note?: string
}

const GOAL = 2500

function emptyResponse(note: string): RevenueResponse {
  return {
    allTime: 0,
    month: 0,
    today: 0,
    yesterday: 0,
    sevenDay: 0,
    goal: GOAL,
    remaining: GOAL,
    note,
  }
}

export async function GET() {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) {
    // Soft-fail: widget can still render zeros instead of a red error state.
    return NextResponse.json(
      emptyResponse('STRIPE_SECRET_KEY not set — revenue data not yet populated'),
      { status: 200 },
    )
  }

  const stripe = new Stripe(key, { apiVersion: '2026-02-25.clover' })

  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const todayTs = Math.floor(startOfToday.getTime() / 1000)

  const startOfYesterday = todayTs - 86400
  const sevenDaysAgo = todayTs - 7 * 86400

  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)
  const monthTs = Math.floor(startOfMonth.getTime() / 1000)

  let allTimeCents = 0
  let monthCents = 0
  let todayCents = 0
  let yesterdayCents = 0
  let sevenDayCents = 0

  // Paginate through all successful charges, guarded so Stripe failures
  // never produce an unhandled 500.
  try {
    let hasMore = true
    let startingAfter: string | undefined = undefined

    while (hasMore) {
      const params: Stripe.ChargeListParams = {
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      }

      const charges = await stripe.charges.list(params)

      for (const charge of charges.data) {
        if (charge.status !== 'succeeded') continue
        const amt = charge.amount_captured ?? charge.amount ?? 0
        const ts = charge.created

        allTimeCents += amt
        if (ts >= monthTs) monthCents += amt
        if (ts >= todayTs) todayCents += amt
        if (ts >= startOfYesterday && ts < todayTs) yesterdayCents += amt
        if (ts >= sevenDaysAgo) sevenDayCents += amt
      }

      hasMore = charges.has_more
      if (charges.data.length > 0) {
        startingAfter = charges.data[charges.data.length - 1].id
      } else {
        hasMore = false
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'unknown Stripe error'
    return NextResponse.json(
      { error: `Failed to load revenue from Stripe: ${msg}` },
      { status: 500 },
    )
  }

  const toDollars = (cents: number) => Math.round(cents) / 100
  const allTime = toDollars(allTimeCents)

  const response: RevenueResponse = {
    allTime,
    month: toDollars(monthCents),
    today: toDollars(todayCents),
    yesterday: toDollars(yesterdayCents),
    sevenDay: toDollars(sevenDayCents),
    goal: GOAL,
    remaining: Math.max(0, GOAL - allTime),
  }

  return NextResponse.json(response)
}
