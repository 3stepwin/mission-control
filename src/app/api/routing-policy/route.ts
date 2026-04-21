import { NextResponse } from 'next/server'
import { readFile } from 'fs/promises'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const raw = await readFile('/tmp/routing-policy-v3.json', 'utf-8')
    const data = JSON.parse(raw)
    return NextResponse.json(data)
  } catch {
    return NextResponse.json({ error: 'routing-policy-v3.json not found or invalid' }, { status: 404 })
  }
}
