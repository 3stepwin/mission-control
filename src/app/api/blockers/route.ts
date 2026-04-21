import { NextRequest, NextResponse } from 'next/server'
import { getDatabase } from '@/lib/db'
import { requireRole } from '@/lib/auth'

export const dynamic = 'force-dynamic'

interface Blocker {
  id: number
  name: string
  affects: string
  severity: 'critical' | 'high' | 'medium'
  created_at: number
  resolved_at: number | null
}

function ensureBlockersTable() {
  const db = getDatabase()
  db.exec(`
    CREATE TABLE IF NOT EXISTS blockers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      affects TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'high',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      resolved_at INTEGER DEFAULT NULL
    )
  `)
}

export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  ensureBlockersTable()
  const db = getDatabase()

  const showResolved = request.nextUrl.searchParams.get('resolved') === 'true'
  const rows = showResolved
    ? db.prepare('SELECT * FROM blockers ORDER BY severity ASC, created_at DESC').all()
    : db.prepare('SELECT * FROM blockers WHERE resolved_at IS NULL ORDER BY severity ASC, created_at DESC').all()

  return NextResponse.json({ blockers: rows, total: rows.length })
}

export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'operator')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  ensureBlockersTable()
  const db = getDatabase()
  const body = await request.json()
  const { name, affects, severity = 'high' } = body

  if (!name || !affects) {
    return NextResponse.json({ error: 'name and affects are required' }, { status: 400 })
  }

  const result = db.prepare('INSERT INTO blockers (name, affects, severity) VALUES (?, ?, ?)').run(name, affects, severity)
  return NextResponse.json({ id: result.lastInsertRowid, name, affects, severity })
}

export async function PUT(request: NextRequest) {
  const auth = requireRole(request, 'operator')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  ensureBlockersTable()
  const db = getDatabase()
  const body = await request.json()
  const { id, resolved } = body

  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

  if (resolved) {
    db.prepare('UPDATE blockers SET resolved_at = unixepoch() WHERE id = ?').run(id)
  } else {
    db.prepare('UPDATE blockers SET resolved_at = NULL WHERE id = ?').run(id)
  }

  return NextResponse.json({ ok: true })
}

export async function DELETE(request: NextRequest) {
  const auth = requireRole(request, 'admin')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  ensureBlockersTable()
  const db = getDatabase()
  const { id } = await request.json()

  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  db.prepare('DELETE FROM blockers WHERE id = ?').run(id)
  return NextResponse.json({ ok: true })
}
