import { promises as fs } from 'node:fs'
import path from 'node:path'

export const HIVE_ROOT = '/Users/minihive/HIVE-AGENTS'
export const TASKBOARD_PATH = path.join(HIVE_ROOT, 'SHARED-TASKBOARD.md')

export interface TaskboardRow {
  status: string
  owner: string
  task: string
  artifact: string
  timestamp?: string
}

/**
 * Reads /Users/minihive/HIVE-AGENTS/SHARED-TASKBOARD.md and returns the first
 * `limit` rows matching the pipe-delimited taskboard format (as they appear
 * in file order). This preserves the original hive-cashflow behavior.
 *
 * For newest-first ordering (e.g. live war-room feed), use `readTaskboardRowsNewestFirst`.
 */
export async function readTaskboardRows(limit = 24): Promise<TaskboardRow[]> {
  const all = await readAllTaskboardRows()
  return all.slice(0, limit)
}

/**
 * Newest-first slice. Assumes rows are appended chronologically at the end of
 * the file (which is the convention enforced by TASKBOARD-PROTOCOL.md).
 */
export async function readTaskboardRowsNewestFirst(limit = 24): Promise<TaskboardRow[]> {
  const all = await readAllTaskboardRows()
  return all.slice(-limit).reverse()
}

/**
 * Strip inline markdown decorations (`**bold**`, `_italic_`, `` `code` ``,
 * leading `✅/🔄/⏸/🔴/💬 agent` emoji prefix inside an owner cell written like
 * `🔄 claude-code`). Preserves the status emoji itself — only cleans the
 * owner / task / artifact cells.
 *
 * Real taskboard rows mix two formats:
 *   `| ✅ | david | Sent 3 DMs | ~/.hermes/LEDGER.md |`
 *   `| 2026-04-23 | ✅ claude-code | war-room-phase-1 | Shipped … | path |`
 *
 * The second format leaks a leading date + emoji-agent prefix into the cells.
 * Normalize both shapes so consumers always see `status / owner / task /
 * artifact` aligned, regardless of whether the row starts with a date or not.
 */
const STATUS_EMOJI_RE = /(✅|🔄|⏸|🔴|💬|🛑)/
const DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}$/
const INLINE_MARKDOWN_RE = /(\*\*|__|`|~~)/g

function stripMarkdown(cell: string): string {
  return cell.replace(INLINE_MARKDOWN_RE, '').trim()
}

function parseRow(cells: string[]): TaskboardRow {
  const clean = cells.map(stripMarkdown)

  // Case A: first cell is a YYYY-MM-DD date. The next cell has "emoji agent".
  //   clean = [date, "✅ claude-code", task, artifact, timestamp?]
  if (clean.length > 0 && DATE_PREFIX_RE.test(clean[0])) {
    const dateCell = clean[0]
    const ownerBlob = clean[1] || ''
    const statusMatch = ownerBlob.match(STATUS_EMOJI_RE)
    const status = statusMatch ? statusMatch[1] : ''
    const owner = stripMarkdown(ownerBlob.replace(STATUS_EMOJI_RE, '').trim())
    return {
      status,
      owner,
      task: clean[2] || '',
      artifact: clean[3] || '',
      timestamp: clean[4] || dateCell || undefined,
    }
  }

  // Case B: classic shape. `| status | owner | task | artifact | ts? |`.
  //   clean = ["✅", owner, task, artifact, timestamp?]
  //   Sometimes owner cell itself carries markdown (e.g. **Agent**).
  const firstStatusMatch = (clean[0] || '').match(STATUS_EMOJI_RE)
  return {
    status: firstStatusMatch ? firstStatusMatch[1] : clean[0] || '',
    owner: clean[1] || '',
    task: clean[2] || '',
    artifact: clean[3] || '',
    timestamp: clean[4] || undefined,
  }
}

async function readAllTaskboardRows(): Promise<TaskboardRow[]> {
  try {
    const markdown = await fs.readFile(TASKBOARD_PATH, 'utf8')
    return markdown
      .split('\n')
      .filter((line) =>
        // Accept both classic `| ✅ | …` and dated `| 2026-04-23 | ✅ owner | …`.
        /^\|\s*(✅|🔄|⏸|🔴|💬|🛑)\s*\|/.test(line)
        || /^\|\s*\d{4}-\d{2}-\d{2}\s*\|\s*(✅|🔄|⏸|🔴|💬|🛑)/.test(line)
      )
      .map((line) => {
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim())
        return parseRow(cells)
      })
  } catch {
    return []
  }
}
