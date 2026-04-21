import { NextResponse } from 'next/server'
import { exec } from 'child_process'
import { promisify } from 'util'

export const dynamic = 'force-dynamic'

const execAsync = promisify(exec)

async function checkQdrant(): Promise<{ status: string; collections: string[] }> {
  try {
    const res = await fetch('http://localhost:6333/collections', { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return { status: 'error', collections: [] }
    const data = await res.json()
    const names = (data.result?.collections ?? []).map((c: { name: string }) => c.name)
    return { status: 'running', collections: names }
  } catch {
    return { status: 'stopped', collections: [] }
  }
}

async function checkTmux(): Promise<string[]> {
  try {
    const { stdout } = await execAsync('tmux -S ~/.tmux/sock list-sessions 2>/dev/null')
    return stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':')[0])
  } catch {
    return []
  }
}

async function checkTrueRecall(): Promise<{ status: string; pids: string[] }> {
  try {
    const { stdout } = await execAsync('ps aux | grep "true-recall\\|qdrant" | grep -v grep')
    const pids = stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const parts = line.trim().split(/\s+/)
        return parts[1] || ''
      })
    return { status: pids.length > 0 ? 'running' : 'stopped', pids }
  } catch {
    return { status: 'stopped', pids: [] }
  }
}

export async function GET() {
  const [qdrant, tmux, trueRecall] = await Promise.all([
    checkQdrant(),
    checkTmux(),
    checkTrueRecall(),
  ])

  return NextResponse.json({ qdrant, tmux_sessions: tmux, true_recall: trueRecall })
}
