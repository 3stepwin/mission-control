/**
 * seed-agents-from-soul.ts
 *
 * Reads every `/Users/minihive/HIVE-AGENTS/<agent>/SOUL.md` file, parses the
 * loose human-written Markdown into the 12-field UOS Agent Identity shape, and
 * upserts one row per agent into the `agents` SQLite table.
 *
 * UOS source of truth: `src/lib/uos.ts` (agentIdentitySchema, enums, helpers).
 * Columns written come from migration 044_uos_agent_identity.
 *
 * At the END we always make sure the two static rows exist:
 *   - UOS_OWNER_NAME    (Level 0 — Owner)
 *   - UOS_GOVERNOR_NAME (Level 1 — Governor, reports_to = owner)
 *
 * Run:
 *   npx tsx scripts/seed-agents-from-soul.ts
 *     [--agents-dir=/Users/minihive/HIVE-AGENTS]
 *     [--workspace-id=1]
 *     [--dry-run]
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import { join } from 'path'
import {
  agentIdentitySchema,
  normalizeHierarchyLevel,
  stringifyListField,
  UOS_DEPARTMENTS,
  UOS_HIERARCHY_NUMBER,
  UOS_OWNER_NAME,
  UOS_GOVERNOR_NAME,
  type AgentIdentityInput,
  type UOSDepartment,
  type UOSHierarchyLevel,
} from '../src/lib/uos'
import { getDatabase } from '../src/lib/db'

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

interface CliArgs {
  agentsDir: string
  workspaceId: number
  dryRun: boolean
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    agentsDir: '/Users/minihive/HIVE-AGENTS',
    workspaceId: 1,
    dryRun: false,
  }
  for (const arg of argv.slice(2)) {
    if (arg === '--dry-run' || arg === '-n') {
      out.dryRun = true
    } else if (arg.startsWith('--agents-dir=')) {
      out.agentsDir = arg.slice('--agents-dir='.length)
    } else if (arg.startsWith('--workspace-id=')) {
      const n = Number(arg.slice('--workspace-id='.length))
      if (Number.isFinite(n) && n > 0) out.workspaceId = n
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Heuristics — department / hierarchy from free-form text
// ---------------------------------------------------------------------------

/**
 * Map a free-form role string (e.g. "Content creation + video distribution")
 * onto one of the six UOS departments. Returns undefined when nothing matches
 * so the caller can fall through to explicit "## Department" headers.
 */
function inferDepartment(roleText: string | undefined | null): UOSDepartment | undefined {
  if (!roleText) return undefined
  const lc = roleText.toLowerCase()

  // Direct enum match wins.
  for (const d of UOS_DEPARTMENTS) {
    if (lc.includes(d.toLowerCase())) return d
  }

  // Score-based: every rule checks a keyword set; whichever fires the most
  // wins. Ties broken by declaration order. This avoids "distribution"
  // stealing Mark (Content) just because it appears after "content creation".
  const rules: Array<{ re: RegExp; dept: UOSDepartment }> = [
    { re: /\b(proof|case\s+stud(?:y|ies)|demo|scan|qa|quality|evidence|before[-/]after)\b/g, dept: 'Proof' },
    { re: /\b(content|creation|blog|script|copywrit|editorial|lead\s+magnet)\b/g, dept: 'Content' },
    { re: /\b(distribut|publish|schedul|outreach|cross.?platform|posting|funnel|ads?|ctr|replies|pipeline|conversion)\b/g, dept: 'Distribution' },
    { re: /\b(community|group|engage|audience|retention|support)\b/g, dept: 'Community' },
    { re: /\b(product|cto|delivery\s+infra|storefront|offer|pricing|packaging|deliverable|buyer|infrastructure|\binfra\b|uptime|recovery|devops)\b/g, dept: 'Product' },
    { re: /\b(recon|research|competit|trend|signals|market\s+research|pain\s+point|intel|lead\s+qualif|qualif|qualified\s+leads?)\b/g, dept: 'Recon' },
  ]
  let bestDept: UOSDepartment | undefined
  let bestScore = 0
  for (const { re, dept } of rules) {
    const matches = lc.match(re)
    const score = matches ? matches.length : 0
    if (score > bestScore) {
      bestDept = dept
      bestScore = score
    }
  }
  if (bestDept) return bestDept
  // Simple single-keyword fallbacks for role verbs.
  if (/\b(lead|replies)\b/.test(lc)) return 'Distribution'
  if (/\bstripe\b/.test(lc)) return 'Product'
  return undefined
}

/**
 * Map "Chief under David", "Governor", "Sub-agent", etc. to UOS hierarchy.
 */
function inferHierarchy(soul: string): UOSHierarchyLevel | undefined {
  const lc = soul.toLowerCase()

  // "You are a Chief under David" is the most common self-declaration in the
  // Hermes SOUL template, and it co-occurs with "David ... Level 1 Governor"
  // (referring to the PARENT). Check self-as-Chief FIRST so we don't mis-match
  // the parent-pointer as our own hierarchy.
  if (/\byou are (?:a |an |the )?[*_`]*chief\b/.test(lc)) return 'Chief'
  if (/\byou are (?:a |an |the )?[*_`]*(?:worker|sub.?agent)\b/.test(lc)) return 'Worker'
  if (/\byou are (?:a |an |the )?[*_`]*lead\b/.test(lc)) return 'Lead'
  if (/\byou are (?:a |an |the )?[*_`]*governor\b/.test(lc)) return 'Governor'
  if (/\byou are (?:a |an |the )?[*_`]*owner\b/.test(lc)) return 'Owner'

  // Section-style "## Core Identity" etc — fall back to any near-self phrase.
  if (/\bquality assurance chief\b/.test(lc)) return 'Chief'
  if (/\bchief\s+distribution\b|\bchief\s+(?:product|proof|content|recon|community)\b/.test(lc)) return 'Chief'
  if (/hive\s+os\s+governor|executive\s+governor|lead\s+agent/.test(lc)) return 'Governor'

  return undefined
}

// ---------------------------------------------------------------------------
// Markdown helpers
// ---------------------------------------------------------------------------

/**
 * Return the body of a top-level or nested header, e.g. `## Department`.
 * Body is everything until the next `#`-prefixed header (or EOF).
 */
function sectionBody(md: string, header: string): string | null {
  // Scan line-by-line rather than fight with regex multiline + EOF edge cases.
  const headerLc = header.toLowerCase()
  const lines = md.split('\n')
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(#{1,6})\s*(.+?)\s*$/)
    if (!m) continue
    const text = m[2].toLowerCase()
    if (text === headerLc || text.startsWith(headerLc + ' ')) {
      start = i + 1
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start; i < lines.length; i++) {
    if (/^\s*#{1,6}\s/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').trim()
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Extract top-level bullet items from a markdown block. Handles `- `, `* `,
 * `• `, numbered lists. For each bullet we take whatever is before the first
 * ` — ` / ` - ` / `:` separator as the label; fall back to the full line.
 */
function bulletItems(body: string | null): string[] {
  if (!body) return []
  const lines = body.split('\n')
  const items: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    const m = line.match(/^(?:[-*•]|\d+\.)\s+(.*)$/)
    if (!m) continue
    let item = m[1].trim()
    // Strip markdown bold/italic around the label.
    item = item.replace(/^\*\*(.*?)\*\*/, '$1').replace(/^`(.*?)`/, '$1')
    // Cut at first " — " / " - " / ":" for the label portion.
    const cut = item.search(/\s+[—–-]\s+|:\s+/)
    if (cut > 0) item = item.slice(0, cut)
    item = item.replace(/^[`*_]+|[`*_]+$/g, '').trim()
    if (item) items.push(item)
  }
  return items
}

/** First line of a block, trimmed. */
function firstLine(s: string | null): string | null {
  if (!s) return null
  const first = s.split('\n').map((x) => x.trim()).find((x) => x.length > 0)
  return first ?? null
}

/**
 * Match a simple `- **Name:** value` or `**Name:** value` inline field.
 */
function inlineField(md: string, name: string): string | null {
  const re = new RegExp(
    `^\\s*[-*•]?\\s*\\*{0,2}${escapeRegex(name)}\\*{0,2}\\s*:\\s*[\`]?([^\`\\n]+?)[\`]?\\s*$`,
    'im',
  )
  const m = md.match(re)
  return m ? m[1].trim() : null
}

// ---------------------------------------------------------------------------
// parseSoulMd — the main field-extractor
// ---------------------------------------------------------------------------

export interface ParsedSoul extends AgentIdentityInput {
  /** Convenient copy of the agent directory slug (lowercased). */
  slug: string
  /** Legacy `role` column (short, human-readable). */
  role?: string
  /** Full SOUL.md body so we can store it in `soul_content`. */
  soul_content?: string
}

export function parseSoulMd(path: string): ParsedSoul {
  const raw = readFileSync(path, 'utf8')
  const slug = path.split('/').slice(-2, -1)[0]?.toLowerCase() ?? 'unknown'

  // ---- name / role from the top header ----
  // Shapes we see:
  //   "# SOUL.md — MARK (Content creation + video distribution)"
  //   "# SOUL.md — Dispatch (Chief Distribution)"
  //   "# DAVID — HIVE OS Governor"
  let agent_name: string | undefined
  let role: string | undefined
  const headerMatch = raw.match(/^#\s+(.+)$/m)
  if (headerMatch) {
    const headerText = headerMatch[1]
    // Strip leading "SOUL.md —" or similar.
    const stripped = headerText.replace(/^SOUL\.md\s*[—–-]\s*/i, '').trim()
    const parenMatch = stripped.match(/^([A-Z][A-Za-z0-9_.-]{0,60})\s*[\(（]\s*(.+?)\s*[\)）]\s*$/i)
    const dashMatch = stripped.match(/^([A-Z][A-Za-z0-9_.-]{0,60})\s*[—–-]\s*(.+)$/i)
    if (parenMatch) {
      agent_name = parenMatch[1]
      role = parenMatch[2]
    } else if (dashMatch) {
      agent_name = dashMatch[1]
      role = dashMatch[2]
    } else {
      // Single-word fallback.
      const soloMatch = stripped.match(/^([A-Z][A-Za-z0-9_.-]{0,60})\b/)
      if (soloMatch) agent_name = soloMatch[1]
    }
  }
  // Prefer the directory slug as the canonical name (normalized casing).
  if (!agent_name) agent_name = slug
  agent_name = agent_name.toLowerCase()

  // ---- Also try "Your role:" line if role is empty. ----
  if (!role) {
    const roleLine = inlineField(raw, 'Your role') ?? inlineField(raw, 'Role') ?? inlineField(raw, 'Title')
    if (roleLine) role = roleLine
  }

  // ---- Department ----
  let department: UOSDepartment | undefined
  const deptBody = sectionBody(raw, 'Department')
  const deptExplicit = deptBody ? firstLine(deptBody) : null
  if (deptExplicit) {
    const hit = UOS_DEPARTMENTS.find((d) => deptExplicit.toLowerCase().includes(d.toLowerCase()))
    if (hit) department = hit
  }
  if (!department) department = inferDepartment(role)

  // ---- Hierarchy level ----
  let hierarchy_level: UOSHierarchyLevel | undefined
  const hierarchyBody = sectionBody(raw, 'Hierarchy Level') ?? sectionBody(raw, 'Level')
  const hierarchyExplicit = hierarchyBody ? firstLine(hierarchyBody) : null
  if (hierarchyExplicit) {
    hierarchy_level = normalizeHierarchyLevel(hierarchyExplicit) ?? undefined
  }
  if (!hierarchy_level) {
    hierarchy_level = inferHierarchy(raw)
  }
  // Slug-based overrides for the known Hermes topology.
  if (!hierarchy_level) {
    if (slug === 'david') hierarchy_level = 'Governor'
    else if (slug === 'coder' || slug === 'researcher') hierarchy_level = 'Worker'
  } else if (slug === 'coder' || slug === 'researcher') {
    // SOUL.md calls them "Chief" in the identity blurb but they're actually
    // sub-agents dispatchable by David. UOS treats them as Worker.
    hierarchy_level = 'Worker'
  }

  // ---- reports_to ----
  let reports_to: string | undefined
  const rtBody = sectionBody(raw, 'Reports To') ?? sectionBody(raw, 'Parent')
  const rtExplicit = rtBody ? firstLine(rtBody)?.replace(/^[-*•]\s*/, '') : null
  if (rtExplicit) reports_to = stripMarkdownEmphasis(rtExplicit)
  if (!reports_to) {
    const governor = inlineField(raw, 'Governor') ?? inlineField(raw, 'Reports to')
    if (governor) {
      // "David (Hermes Agent v0.10.0 ...)" → "David". Strip parenthetical.
      const cleaned = stripMarkdownEmphasis(governor).replace(/\s*\(.*\)\s*$/, '').trim()
      if (cleaned) reports_to = cleaned
    }
  }
  if (!reports_to && hierarchy_level === 'Chief') reports_to = UOS_GOVERNOR_NAME
  if (!reports_to && hierarchy_level === 'Worker') reports_to = UOS_GOVERNOR_NAME
  if (!reports_to && hierarchy_level === 'Governor') reports_to = UOS_OWNER_NAME

  // ---- responsible_for (scopes / responsibilities) ----
  let responsible_for: string[] | undefined
  const respBody =
    sectionBody(raw, 'Responsible For') ??
    sectionBody(raw, 'Business scopes you own') ??
    sectionBody(raw, 'Scopes') ??
    sectionBody(raw, 'Owns')
  const respItems = bulletItems(respBody)
  if (respItems.length > 0) responsible_for = respItems

  // ---- not_responsible_for ----
  let not_responsible_for: string[] | undefined
  const nrBody =
    sectionBody(raw, 'Not Responsible For') ??
    sectionBody(raw, 'Out of scope') ??
    sectionBody(raw, 'You do not')
  const nrItems = bulletItems(nrBody)
  if (nrItems.length > 0) not_responsible_for = nrItems

  // ---- primary_kpis ----
  let primary_kpis: string[] | undefined
  const kpiBody =
    sectionBody(raw, 'Primary KPIs') ??
    sectionBody(raw, 'KPIs')
  const kpiItems = bulletItems(kpiBody)
  if (kpiItems.length > 0) primary_kpis = kpiItems
  if (!primary_kpis) {
    // Hermes SOUL template: "## Your metric" uses `- **Name:** \`metric_name\``.
    const metric = inlineField(raw, 'Name')
    if (metric) primary_kpis = [metric.replace(/^`|`$/g, '').trim()]
  }

  // ---- required_outputs ----
  let required_outputs: string[] | undefined
  const outBody =
    sectionBody(raw, 'Required Outputs') ??
    sectionBody(raw, 'Outputs') ??
    sectionBody(raw, 'Return contract')
  const outItems = bulletItems(outBody)
  if (outItems.length > 0) required_outputs = outItems

  // ---- default_status_format ----
  let default_status_format: string | undefined
  const dsfBody = sectionBody(raw, 'Default Status Format') ?? sectionBody(raw, 'Status Format')
  const dsfLine = dsfBody ? firstLine(dsfBody) : null
  if (dsfLine) default_status_format = dsfLine
  // Heuristic: look for an inline `[START xxx] -> [ACTION xxx]` example.
  if (!default_status_format) {
    const m = raw.match(/`\[START[^`]*`\s*->\s*`\[ACTION[^`]*`\s*->\s*`\[RESULT[^`]*`/i)
    if (m) default_status_format = m[0].slice(0, 80)
  }

  // ---- handoff_targets ----
  let handoff_targets: string[] | undefined
  const hoBody =
    sectionBody(raw, 'Handoff Targets') ??
    sectionBody(raw, 'Handoffs') ??
    sectionBody(raw, 'Handoff to')
  const hoItems = bulletItems(hoBody)
  if (hoItems.length > 0) handoff_targets = hoItems

  // ---- platform ----
  let platform: string | undefined
  const platBody = sectionBody(raw, 'Platform')
  const platExplicit = platBody ? firstLine(platBody) : null
  if (platExplicit) platform = platExplicit
  if (!platform) {
    if (/hermes\s+agent/i.test(raw) || /~\/\.hermes\/profiles/.test(raw)) platform = 'hermes'
    else if (/openclaw/i.test(raw)) platform = 'openclaw'
  }

  return {
    slug,
    agent_name,
    role,
    department,
    hierarchy_level,
    reports_to,
    responsible_for,
    not_responsible_for,
    primary_kpis,
    required_outputs,
    default_status_format,
    handoff_targets,
    platform,
    soul_content: raw,
  }
}

function stripMarkdownEmphasis(s: string): string {
  return s
    .replace(/^\*{1,3}|\*{1,3}$/g, '')
    .replace(/^`+|`+$/g, '')
    .trim()
}

// ---------------------------------------------------------------------------
// Upsert
// ---------------------------------------------------------------------------

type UpsertStatus = 'seeded' | 'updated' | 'skipped'

interface UpsertResult {
  status: UpsertStatus
  reason?: string
}

function upsertAgent(
  db: ReturnType<typeof getDatabase>,
  identity: AgentIdentityInput & { role?: string; soul_content?: string },
  workspaceId: number,
  dryRun: boolean,
): UpsertResult {
  // Validate against partial schema — the spec says "Validate each record
  // against agentIdentitySchema.partial() before insert."
  const parsed = agentIdentitySchema.partial().safeParse({
    agent_name: identity.agent_name,
    platform: identity.platform,
    business_role: identity.role,
    hierarchy_level: identity.hierarchy_level,
    department: identity.department,
    reports_to: identity.reports_to,
    responsible_for: identity.responsible_for,
    not_responsible_for: identity.not_responsible_for,
    primary_kpis: identity.primary_kpis,
    required_outputs: identity.required_outputs,
    default_status_format: identity.default_status_format,
    handoff_targets: identity.handoff_targets,
  })
  if (!parsed.success) {
    return {
      status: 'skipped',
      reason: 'zod validation failed: ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; '),
    }
  }

  const name = (identity.agent_name ?? '').trim()
  if (!name) return { status: 'skipped', reason: 'missing agent_name' }

  const uosColumns = {
    department: identity.department ?? null,
    hierarchy_level: identity.hierarchy_level ?? null,
    reports_to: identity.reports_to ?? null,
    responsible_for: stringifyListField(identity.responsible_for ?? null),
    not_responsible_for: stringifyListField(identity.not_responsible_for ?? null),
    primary_kpis: stringifyListField(identity.primary_kpis ?? null),
    required_outputs: stringifyListField(identity.required_outputs ?? null),
    default_status_format: identity.default_status_format ?? null,
    handoff_targets: stringifyListField(identity.handoff_targets ?? null),
    platform: identity.platform ?? null,
  }

  if (dryRun) {
    return { status: 'seeded', reason: '(dry-run; would write)' }
  }

  const now = Math.floor(Date.now() / 1000)
  // `name` is globally UNIQUE in schema.sql, so workspace_id is informational.
  // Spec says "upsert by name" — we do that.
  const existing = db
    .prepare('SELECT id, workspace_id FROM agents WHERE name = ?')
    .get(name) as { id: number; workspace_id?: number } | undefined

  if (existing) {
    // Update: overwrite ALL UOS columns from the parse (include nulls — the
    // seeder is authoritative vs. a human-edited SOUL.md).
    db.prepare(
      `UPDATE agents SET
         role = COALESCE(?, role),
         soul_content = COALESCE(?, soul_content),
         department = ?,
         hierarchy_level = ?,
         reports_to = ?,
         responsible_for = ?,
         not_responsible_for = ?,
         primary_kpis = ?,
         required_outputs = ?,
         default_status_format = ?,
         handoff_targets = ?,
         platform = ?,
         updated_at = ?
       WHERE id = ?`,
    ).run(
      identity.role ?? null,
      identity.soul_content ?? null,
      uosColumns.department,
      uosColumns.hierarchy_level,
      uosColumns.reports_to,
      uosColumns.responsible_for,
      uosColumns.not_responsible_for,
      uosColumns.primary_kpis,
      uosColumns.required_outputs,
      uosColumns.default_status_format,
      uosColumns.handoff_targets,
      uosColumns.platform,
      now,
      existing.id,
    )
    return { status: 'updated' }
  }

  db.prepare(
    `INSERT INTO agents (
       name, role, status, soul_content, source, config,
       created_at, updated_at, last_seen, workspace_id,
       department, hierarchy_level, reports_to, responsible_for, not_responsible_for,
       primary_kpis, required_outputs, default_status_format, handoff_targets, platform
     )
     VALUES (?, ?, 'offline', ?, 'soul.md', '{}', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    name,
    identity.role ?? 'agent',
    identity.soul_content ?? null,
    now,
    now,
    workspaceId,
    uosColumns.department,
    uosColumns.hierarchy_level,
    uosColumns.reports_to,
    uosColumns.responsible_for,
    uosColumns.not_responsible_for,
    uosColumns.primary_kpis,
    uosColumns.required_outputs,
    uosColumns.default_status_format,
    uosColumns.handoff_targets,
    uosColumns.platform,
  )
  return { status: 'seeded' }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function formatLine(name: string, level: UOSHierarchyLevel | undefined, role: string | undefined): string {
  const parts: string[] = []
  if (level) {
    const num = UOS_HIERARCHY_NUMBER[level]
    parts.push(`Level ${num}`)
    parts.push(level)
  }
  if (role) parts.push(role)
  return parts.length > 0 ? `${name} (${parts.join(', ')})` : name
}

function findTopLevelSoulDirs(rootDir: string): string[] {
  if (!existsSync(rootDir)) return []
  const entries = readdirSync(rootDir)
  const out: string[] = []
  for (const e of entries) {
    if (e.startsWith('.')) continue
    // Skip obvious non-agent dirs (archives, backups, logs, tooling).
    if (/^(archive|backup|backups|logs|__pycache__|files-to-fix|github-repos|node_modules|graveyard|luxury-listing-machine|pluginsdepo-build|jarvis|\.venv)/i.test(e)) continue
    const full = join(rootDir, e)
    try {
      if (!statSync(full).isDirectory()) continue
    } catch {
      continue
    }
    const soulPath = join(full, 'SOUL.md')
    if (existsSync(soulPath)) out.push(soulPath)
  }
  return out.sort()
}

async function main() {
  const args = parseArgs(process.argv)
  console.log(`[seed] agents dir = ${args.agentsDir}`)
  console.log(`[seed] workspace  = ${args.workspaceId}`)
  if (args.dryRun) console.log(`[seed] DRY RUN — no DB writes`)

  const db = getDatabase()

  const soulFiles = findTopLevelSoulDirs(args.agentsDir)
  console.log(`[seed] found ${soulFiles.length} SOUL.md files`)

  let seeded = 0
  let updated = 0
  let skipped = 0

  for (const path of soulFiles) {
    let parsed: ParsedSoul
    try {
      parsed = parseSoulMd(path)
    } catch (err: any) {
      console.log(`[skipped] ${path} (parse error: ${err?.message ?? err})`)
      skipped++
      continue
    }

    const res = upsertAgent(db, parsed, args.workspaceId, args.dryRun)
    const label = formatLine(
      parsed.agent_name ?? parsed.slug,
      parsed.hierarchy_level,
      parsed.role,
    )
    if (res.status === 'seeded') {
      seeded++
      console.log(`[seeded] ${label}`)
    } else if (res.status === 'updated') {
      updated++
      console.log(`[updated] ${label}`)
    } else {
      skipped++
      console.log(`[skipped] ${label} (${res.reason ?? 'unknown'})`)
    }
  }

  // ---- Always ensure the two static rows exist ----
  ensureStaticRow(
    db,
    args.workspaceId,
    args.dryRun,
    {
      agent_name: UOS_OWNER_NAME,
      role: 'Owner',
      hierarchy_level: 'Owner',
      platform: 'hive',
    },
  )
  ensureStaticRow(
    db,
    args.workspaceId,
    args.dryRun,
    {
      agent_name: UOS_GOVERNOR_NAME,
      role: 'Lead Agent / Executive Governor (HIVE-1)',
      hierarchy_level: 'Governor',
      reports_to: UOS_OWNER_NAME,
      platform: 'hermes',
    },
  )

  console.log(
    `[seed] done — seeded=${seeded} updated=${updated} skipped=${skipped} (static rows: ${UOS_OWNER_NAME}, ${UOS_GOVERNOR_NAME})`,
  )
}

function ensureStaticRow(
  db: ReturnType<typeof getDatabase>,
  workspaceId: number,
  dryRun: boolean,
  identity: AgentIdentityInput & { role?: string },
): void {
  const res = upsertAgent(db, identity, workspaceId, dryRun)
  const label = formatLine(identity.agent_name, identity.hierarchy_level, identity.role)
  if (res.status === 'seeded') console.log(`[seeded-static] ${label}`)
  else if (res.status === 'updated') console.log(`[ensured-static] ${label}`)
  else console.log(`[skipped-static] ${label} (${res.reason ?? 'unknown'})`)
}

main()
  .then(() => {
    // db.ts kicks off a background scheduler + webhook listener on import.
    // Those keep the node event loop alive, so we exit explicitly.
    process.exit(0)
  })
  .catch((err) => {
    console.error('[seed] fatal:', err)
    process.exit(1)
  })
