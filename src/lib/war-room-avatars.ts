/**
 * War Room agent avatar + color mapping.
 *
 * Used by the War Room live dispatch feed so every chief has a distinct
 * visual identity when responding in a multi-agent deliberation. The feed
 * already renders any `💬 <name>` row from SHARED-TASKBOARD.md; this helper
 * translates `<name>` → a consistent icon + Tailwind color set.
 *
 * Canonical chief roster (see /Users/minihive/HIVE-AGENTS/DAVID-RUNS-HIVE-OS.md
 * and ~/.hermes/personalities/hive.md):
 *   david — governor
 *   bill — outreach
 *   herald — leads
 *   phoenix — proof videos
 *   steve — revenue ops / delivery
 *   sterling — ad copy / paid ads
 *   mark — YouTube/TikTok content
 *   forge — infra ops
 *   lex — research
 *   clay — social posts
 *   garfield — owner
 *   claude-code / codex / cowork — build runtimes (fallback coloring)
 */
export interface AgentAvatar {
  /** Short emoji glyph rendered in front of the name. */
  icon: string
  /** Tailwind text color for the name itself. */
  nameClass: string
  /** Tailwind border color for the left accent bar. */
  borderClass: string
  /** Tailwind background tint for operator-style rows (optional). */
  bgClass: string
}

const FALLBACK: AgentAvatar = {
  icon: '◆',
  nameClass: 'text-zinc-300',
  borderClass: 'border-zinc-600/60',
  bgClass: 'bg-zinc-500/5',
}

const REGISTRY: Record<string, AgentAvatar> = {
  david: {
    icon: '🛡',
    nameClass: 'text-slate-200',
    borderClass: 'border-slate-400/70',
    bgClass: 'bg-slate-400/10',
  },
  bill: {
    icon: '📬',
    nameClass: 'text-amber-300',
    borderClass: 'border-amber-500/70',
    bgClass: 'bg-amber-500/10',
  },
  herald: {
    icon: '📡',
    nameClass: 'text-sky-300',
    borderClass: 'border-sky-500/70',
    bgClass: 'bg-sky-500/10',
  },
  phoenix: {
    icon: '🔥',
    nameClass: 'text-orange-300',
    borderClass: 'border-orange-500/70',
    bgClass: 'bg-orange-500/10',
  },
  steve: {
    icon: '🚢',
    nameClass: 'text-emerald-300',
    borderClass: 'border-emerald-500/70',
    bgClass: 'bg-emerald-500/10',
  },
  sterling: {
    icon: '💰',
    nameClass: 'text-rose-300',
    borderClass: 'border-rose-500/70',
    bgClass: 'bg-rose-500/10',
  },
  mark: {
    icon: '📝',
    nameClass: 'text-violet-300',
    borderClass: 'border-violet-500/70',
    bgClass: 'bg-violet-500/10',
  },
  forge: {
    icon: '🔨',
    nameClass: 'text-stone-200',
    borderClass: 'border-stone-400/70',
    bgClass: 'bg-stone-400/10',
  },
  lex: {
    icon: '🔍',
    nameClass: 'text-teal-300',
    borderClass: 'border-teal-500/70',
    bgClass: 'bg-teal-500/10',
  },
  clay: {
    icon: '🎨',
    nameClass: 'text-pink-300',
    borderClass: 'border-pink-500/70',
    bgClass: 'bg-pink-500/10',
  },
  garfield: {
    icon: '👤',
    nameClass: 'text-white',
    borderClass: 'border-blue-500/70',
    bgClass: 'bg-blue-500/10',
  },
}

/** Normalize an owner cell (e.g. "**David**", "DAVID", "david-governor") → key. */
function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/^[^a-z]+/, '') // strip leading emoji/spaces
    .split(/[\s-]/)[0]
    .trim()
}

export function getAgentAvatar(ownerRaw: string): AgentAvatar {
  const key = normalizeKey(ownerRaw || '')
  return REGISTRY[key] || FALLBACK
}

/**
 * Canonical list of chiefs that should fan out in a War Room deliberation
 * (David is called LAST, with the other responses as context, to synthesize).
 */
export const DELIBERATION_CHIEFS = [
  'bill',
  'herald',
  'phoenix',
  'steve',
  'sterling',
  'mark',
  'forge',
  'lex',
  'clay',
] as const

export const SYNTHESIS_CHIEF = 'david'

/** One-line role description for the deliberation prompt (kept in code to avoid parsing yaml at runtime). */
// NOTE: never use em-dashes in these strings. Bill's chief skill rejects any
// task containing em-dashes. Use commas or periods instead.
export const CHIEF_ROLES: Record<string, string> = {
  bill: 'Chief of Outreach, owns cold email, replies, and pipeline hand-off',
  herald: 'Chief of Leads, owns sourcing and qualification',
  phoenix: 'Chief of Proof, owns scan-video rendering and evidence',
  steve: 'Chief of Revenue Ops, owns Stripe, checkout, and delivery',
  sterling: 'Chief of Conversion, owns ad copy and paid ads',
  mark: 'Chief of Content, owns YouTube and TikTok',
  forge: 'Chief of Infra, owns launchd, crons, and platform health',
  lex: 'Chief of Research, owns synthesis and reference material',
  clay: 'Chief of Social, owns FB, IG, LinkedIn via Tandem',
  david: 'Governor and Chief of Staff, synthesizes the team and recommends',
}
