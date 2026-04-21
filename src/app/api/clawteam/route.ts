import { NextResponse } from 'next/server'
import { exec } from 'child_process'
import { promisify } from 'util'

export const dynamic = 'force-dynamic'

const execAsync = promisify(exec)

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const action = searchParams.get('action') || 'overview'

  try {
    let result: string

    switch (action) {
      case 'overview': {
        try {
          const { stdout } = await execAsync('clawteam team discover --json 2>/dev/null')
          result = stdout || '{"teams":[]}'
        } catch {
          result = '{"teams":[]}'
        }
        break
      }
      case 'tasks': {
        const team = searchParams.get('team')
        if (!team) return NextResponse.json({ error: 'team param required' }, { status: 400 })
        const { stdout } = await execAsync(`clawteam task list ${team} --json 2>/dev/null`)
        result = stdout
        break
      }
      case 'costs': {
        const team = searchParams.get('team')
        if (!team) return NextResponse.json({ error: 'team param required' }, { status: 400 })
        const { stdout } = await execAsync(`clawteam cost show ${team} --json 2>/dev/null`)
        result = stdout
        break
      }
      case 'board': {
        const team = searchParams.get('team')
        if (!team) return NextResponse.json({ error: 'team param required' }, { status: 400 })
        const { stdout } = await execAsync(`clawteam board show ${team} --json 2>/dev/null`)
        result = stdout
        break
      }
      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 })
    }

    try {
      return NextResponse.json(JSON.parse(result))
    } catch {
      return NextResponse.json({ raw: result.trim() })
    }
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'clawteam command failed' }, { status: 500 })
  }
}
