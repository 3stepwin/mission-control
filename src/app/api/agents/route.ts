import { NextRequest, NextResponse } from 'next/server';
import { getDatabase, Agent, db_helpers } from '@/lib/db';
import { eventBus } from '@/lib/event-bus';
import { getTemplate, buildAgentConfig } from '@/lib/agent-templates';
import { writeAgentToConfig, enrichAgentConfigFromWorkspace } from '@/lib/agent-sync';
import { logAuditEvent } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { mutationLimiter } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { validateBody, createAgentSchema } from '@/lib/validation';
import { runOpenClaw } from '@/lib/command';
import { config as appConfig } from '@/lib/config';
import { resolveWithin } from '@/lib/paths';
import path from 'node:path';
import fs from 'node:fs';

/**
 * Paperclip integration — canonical chief roster lives in Paperclip
 * (http://127.0.0.1:3100). We merge its agent list INTO /api/agents so the
 * cockpit reflects the same fleet Garfield sees at :3100, while keeping
 * MC's local session rows (Claude Code / Hermes / Codex heartbeats).
 *
 * Read-only. Paperclip is source of truth for chief metadata (lane, role,
 * icon, title). Matching is by case-insensitive name. On conflict,
 * Paperclip's lane/title/icon win; MC's taskStats and last_seen survive.
 *
 * Fail-soft: 1s timeout, 5s in-memory cache. If Paperclip is down we
 * return MC-local rows only — no exception leaks to the cockpit.
 */
const PAPERCLIP_URL =
  process.env.PAPERCLIP_URL ||
  'http://127.0.0.1:3100';
const PAPERCLIP_COMPANY_ID =
  process.env.PAPERCLIP_COMPANY_ID ||
  '3e8cb68c-324b-4342-a139-068db3251fc0';
const PAPERCLIP_TIMEOUT_MS = 1000;
const PAPERCLIP_CACHE_TTL_MS = 5000;

type PaperclipAgent = {
  id: string;
  name: string;
  role: string | null;
  title: string | null;
  icon: string | null;
  status: string | null;
  capabilities: string | null;
  lastHeartbeatAt: string | null;
  metadata: Record<string, any> | null;
  urlKey: string | null;
};

let paperclipCache: { at: number; agents: PaperclipAgent[] } | null = null;

/**
 * Chief heartbeat JSONL source of truth.
 *
 * Paperclip's lastHeartbeatAt is driven by its internal scheduler; for
 * process/hermes_local adapters (our 10 chiefs) it's usually null or stale
 * because Paperclip doesn't know the chief is pulsing externally. The
 * `ai.hive.chief-heartbeats` launchd plist writes fresh 60s pulses per chief
 * to /Users/minihive/.hermes/chief-heartbeats.jsonl. That JSONL is ground
 * truth for "is the chief alive right now" — overlay it on top of Paperclip.
 */
const CHIEF_HEARTBEAT_JSONL = '/Users/minihive/.hermes/chief-heartbeats.jsonl';
const CHIEF_HEARTBEAT_CACHE_TTL_MS = 3000;

type ChiefHeartbeat = { ts: number; state: string };
let chiefHeartbeatCache: { at: number; byChief: Map<string, ChiefHeartbeat> } | null = null;

function readChiefHeartbeats(): Map<string, ChiefHeartbeat> {
  const now = Date.now();
  if (chiefHeartbeatCache && now - chiefHeartbeatCache.at < CHIEF_HEARTBEAT_CACHE_TTL_MS) {
    return chiefHeartbeatCache.byChief;
  }
  const byChief = new Map<string, ChiefHeartbeat>();
  try {
    const raw = fs.readFileSync(CHIEF_HEARTBEAT_JSONL, 'utf8');
    // Scan from the tail for efficiency; cap at last 4KB worth of lines.
    const lines = raw.split('\n').filter(Boolean);
    // Only look at the last ~200 entries (covers several minutes at 10 chiefs × 60s).
    const tail = lines.slice(-200);
    for (const line of tail) {
      try {
        const row = JSON.parse(line);
        const chief = String(row.chief || '').toLowerCase();
        if (!chief) continue;
        const ts = Date.parse(row.ts);
        if (!Number.isFinite(ts)) continue;
        const existing = byChief.get(chief);
        if (!existing || ts > existing.ts) {
          byChief.set(chief, { ts, state: String(row.state || 'alive') });
        }
      } catch {
        // skip malformed line
      }
    }
  } catch (err: any) {
    logger.warn(
      { err: err?.message || String(err) },
      'chief-heartbeats jsonl read failed, falling back to Paperclip timestamps'
    );
  }
  chiefHeartbeatCache = { at: now, byChief };
  return byChief;
}

async function fetchPaperclipAgents(): Promise<PaperclipAgent[]> {
  const now = Date.now();
  if (paperclipCache && now - paperclipCache.at < PAPERCLIP_CACHE_TTL_MS) {
    return paperclipCache.agents;
  }
  const url = `${PAPERCLIP_URL}/api/companies/${PAPERCLIP_COMPANY_ID}/agents`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAPERCLIP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      // Disable Next's default caching — we manage our own.
      cache: 'no-store',
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'paperclip agents fetch non-200');
      return paperclipCache?.agents ?? [];
    }
    const data = (await res.json()) as PaperclipAgent[];
    paperclipCache = { at: now, agents: Array.isArray(data) ? data : [] };
    return paperclipCache.agents;
  } catch (err: any) {
    // Paperclip down / timeout — serve stale cache if we have any, else empty.
    logger.warn(
      { err: err?.message || String(err) },
      'paperclip agents fetch failed, falling back to MC-local rows'
    );
    return paperclipCache?.agents ?? [];
  } finally {
    clearTimeout(timer);
  }
}

function mergePaperclipAgents(
  mcAgents: any[],
  paperclipAgents: PaperclipAgent[]
): any[] {
  if (paperclipAgents.length === 0) return mcAgents;

  // JSONL heartbeats are the ground-truth liveness signal for the chief fleet
  // (Paperclip's scheduler doesn't post heartbeats for process/hermes_local
  // adapters). Overlay JSONL freshness onto each Paperclip row so MC stops
  // reporting never/stale for chiefs that are in fact pulsing every 60s.
  const chiefHeartbeats = readChiefHeartbeats();
  const STALE_ERROR_MS = 5 * 60 * 1000; // 5 minutes is "still alive"

  // Index MC rows by lower-cased name so we can overlay Paperclip metadata.
  const mcByName = new Map<string, any>();
  for (const a of mcAgents) {
    if (a?.name) mcByName.set(String(a.name).toLowerCase(), a);
  }

  const merged: any[] = [...mcAgents];
  for (const p of paperclipAgents) {
    if (!p?.name) continue;
    const key = p.name.toLowerCase();
    const existing = mcByName.get(key);
    const lane =
      (p.metadata && typeof p.metadata === 'object' && (p.metadata as any).lane) ||
      null;

    // Ground-truth liveness from JSONL. If the chief pulsed within 5 min,
    // treat the row as alive regardless of Paperclip's stale lastHeartbeatAt.
    const pulse = chiefHeartbeats.get(key);
    const paperclipMs = p.lastHeartbeatAt ? Date.parse(p.lastHeartbeatAt) : 0;
    const pulseMs = pulse?.ts ?? 0;
    const freshestMs = Math.max(paperclipMs, pulseMs);
    const isFreshlyAlive =
      pulseMs > 0 && Date.now() - pulseMs < STALE_ERROR_MS;

    const effectiveLastHeartbeatAt =
      freshestMs > 0 ? new Date(freshestMs).toISOString() : p.lastHeartbeatAt;
    const effectiveStatus = isFreshlyAlive
      ? 'idle' // chief pulsing within 5 min overrides Paperclip's stale 'error'
      : p.status;

    const paperclipPatch = {
      paperclip_id: p.id,
      paperclip_url_key: p.urlKey,
      lane,
      title: p.title,
      icon: p.icon,
      capabilities: p.capabilities,
      paperclip_status: effectiveStatus,
      paperclip_last_heartbeat_at: effectiveLastHeartbeatAt,
      paperclip_metadata: p.metadata,
      jsonl_last_heartbeat_at: pulse
        ? new Date(pulse.ts).toISOString()
        : null,
      source_registry: 'paperclip',
    };
    if (existing) {
      // Overlay Paperclip metadata onto MC row in place. Keep MC's
      // taskStats, soul_content. Override last_seen if the JSONL pulse is
      // fresher than the MC DB row (common — MC DB sync is sparse, JSONL
      // pulses every 60s). Override status from stale `error` to `idle`
      // when the chief is proven alive by a recent JSONL pulse.
      const mcLastSeenMs = Number(existing.last_seen) > 0
        ? Number(existing.last_seen) * 1000
        : 0;
      const overallFreshestMs = Math.max(freshestMs, mcLastSeenMs);
      const overlayLastSeen =
        overallFreshestMs > mcLastSeenMs && overallFreshestMs > 0
          ? Math.floor(overallFreshestMs / 1000)
          : existing.last_seen;
      const overlayStatus = isFreshlyAlive ? 'idle' : effectiveStatus;
      Object.assign(existing, {
        ...paperclipPatch,
        last_seen: overlayLastSeen,
        status: overlayStatus,
        // Prefer Paperclip role/title when MC row has a generic role ('agent'/'Agent').
        role:
          existing.role && !/^agent$/i.test(existing.role)
            ? existing.role
            : p.role || existing.role,
      });
    } else {
      // Paperclip row has no MC counterpart — synthesize a virtual row so
      // the cockpit can render it. Use negative IDs to avoid colliding
      // with MC's autoincrement primary keys.
      merged.push({
        id: -Math.abs(
          // stable-ish numeric id derived from uuid so repeat calls match
          Array.from(p.id).reduce(
            (acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0,
            0
          )
        ),
        name: p.name,
        role: p.role || 'agent',
        session_key: null,
        soul_content: null,
        status: isFreshlyAlive ? 'idle' : (p.status || 'offline'),
        last_seen: freshestMs > 0 ? Math.floor(freshestMs / 1000) : null,
        last_activity: null,
        created_at: 0,
        updated_at: 0,
        config: {},
        workspace_id: 1,
        source: 'paperclip',
        content_hash: null,
        workspace_path: null,
        hidden: 0,
        department: null,
        hierarchy_level: null,
        reports_to: null,
        responsible_for: null,
        not_responsible_for: null,
        primary_kpis: null,
        required_outputs: null,
        default_status_format: null,
        handoff_targets: null,
        platform: 'Paperclip',
        working_memory: '',
        runtime_type: null,
        taskStats: {
          total: 0,
          assigned: 0,
          in_progress: 0,
          quality_review: 0,
          done: 0,
          completed: 0,
        },
        ...paperclipPatch,
      });
    }
  }
  return merged;
}

/**
 * GET /api/agents - List all agents with optional filtering
 * Query params: status, role, limit, offset
 */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  try {
    const db = getDatabase();
    const { searchParams } = new URL(request.url);
    const workspaceId = auth.user.workspace_id ?? 1;
    
    // Parse query parameters
    const status = searchParams.get('status');
    const role = searchParams.get('role');
    const showHidden = searchParams.get('show_hidden') === 'true';
    // Stale-row filter: agents with last_seen older than STALE_THRESHOLD_DAYS
    // are excluded by default (matches the Paperclip cleanup pattern). Pass
    // ?show_stale=true to include them for debugging / admin views.
    const showStale = searchParams.get('show_stale') === 'true';
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
    const offset = parseInt(searchParams.get('offset') || '0');

    // "Stale" = agent has NEVER had a heartbeat (last_seen IS NULL) AND was
    // created more than STALE_THRESHOLD_DAYS ago. These are orphaned DB rows
    // from past imports. Agents with any last_seen (even old) still show so
    // Garfield can see his fleet; the UI sorts/filters by recency client-side.
    const STALE_THRESHOLD_DAYS = 7;
    const staleCutoff = Math.floor(Date.now() / 1000) - STALE_THRESHOLD_DAYS * 86400;

    // Build dynamic query
    let query = 'SELECT * FROM agents WHERE workspace_id = ?';
    const params: any[] = [workspaceId];

    if (!showHidden) {
      query += ' AND hidden = 0';
    }

    // Stale filter — only applied when caller did not pin to a specific status.
    // Hide orphaned rows that (a) have NEVER had a heartbeat (last_seen IS NULL)
    // AND (b) were created more than STALE_THRESHOLD_DAYS ago. Rows with any
    // prior heartbeat (even old) pass — cosmetic "last seen 3 days ago" is
    // better than hiding the whole fleet.
    if (!showStale && !status) {
      query += ' AND NOT (last_seen IS NULL AND created_at < ?)';
      params.push(staleCutoff);
    }

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }

    if (role) {
      query += ' AND role = ?';
      params.push(role);
    }

    query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const stmt = db.prepare(query);
    const agents = stmt.all(...params) as Agent[];
    
    // Parse JSON config field
    const agentsWithParsedData = agents.map(agent => ({
      ...agent,
      config: enrichAgentConfigFromWorkspace(agent.config ? JSON.parse(agent.config) : {})
    }));
    
    // Get task counts for all listed agents in one query (avoids N+1 queries)
    const agentNames = agentsWithParsedData.map(agent => agent.name).filter(Boolean)
    const taskStatsByAgent = new Map<string, { total: number; assigned: number; in_progress: number; quality_review: number; done: number }>()

    if (agentNames.length > 0) {
      const placeholders = agentNames.map(() => '?').join(', ')
      const groupedTaskStats = db.prepare(`
        SELECT
          assigned_to,
          COUNT(*) as total,
          SUM(CASE WHEN status = 'assigned' THEN 1 ELSE 0 END) as assigned,
          SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
          SUM(CASE WHEN status = 'quality_review' THEN 1 ELSE 0 END) as quality_review,
          SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done
        FROM tasks
        WHERE workspace_id = ? AND assigned_to IN (${placeholders})
        GROUP BY assigned_to
      `).all(workspaceId, ...agentNames) as Array<{
        assigned_to: string
        total: number | null
        assigned: number | null
        in_progress: number | null
        quality_review: number | null
        done: number | null
      }>

      for (const row of groupedTaskStats) {
        taskStatsByAgent.set(row.assigned_to, {
          total: row.total || 0,
          assigned: row.assigned || 0,
          in_progress: row.in_progress || 0,
          quality_review: row.quality_review || 0,
          done: row.done || 0,
        })
      }
    }

    const agentsWithStats = agentsWithParsedData.map(agent => {
      const taskStats = taskStatsByAgent.get(agent.name) || {
        total: 0,
        assigned: 0,
        in_progress: 0,
        quality_review: 0,
        done: 0,
      }

      return {
        ...agent,
        taskStats: {
          ...taskStats,
          completed: taskStats.done,
        }
      };
    });
    
    // Get total count for pagination (must mirror the same filters as the list query)
    let countQuery = 'SELECT COUNT(*) as total FROM agents WHERE workspace_id = ?';
    const countParams: any[] = [workspaceId];
    if (!showHidden) {
      countQuery += ' AND hidden = 0';
    }
    if (!showStale && !status) {
      countQuery += ' AND NOT (last_seen IS NULL AND created_at < ?)';
      countParams.push(staleCutoff);
    }
    if (status) {
      countQuery += ' AND status = ?';
      countParams.push(status);
    }
    if (role) {
      countQuery += ' AND role = ?';
      countParams.push(role);
    }
    const countRow = db.prepare(countQuery).get(...countParams) as { total: number };

    // Merge Paperclip's canonical chief roster (read-only). Fail-soft:
    // if Paperclip is down, returns MC-local rows within ~1s.
    // Names matching Paperclip are re-admitted even if the MC-only stale
    // filter hid them — the Paperclip row is the canonical source for chiefs
    // and JSONL heartbeats will supply freshness inside mergePaperclipAgents.
    const paperclipAgents = await fetchPaperclipAgents();
    const paperclipNamesLower = new Set(
      paperclipAgents
        .map(p => (p?.name ? String(p.name).toLowerCase() : ''))
        .filter(Boolean)
    );
    const currentNamesLower = new Set(
      agentsWithStats.map(a => (a?.name ? String(a.name).toLowerCase() : '')).filter(Boolean)
    );
    const missingChiefNames = [...paperclipNamesLower].filter(
      n => !currentNamesLower.has(n)
    );
    let readmitted: any[] = [];
    if (missingChiefNames.length > 0) {
      const placeholders = missingChiefNames.map(() => '?').join(', ');
      readmitted = db.prepare(
        `SELECT * FROM agents WHERE workspace_id = ? AND hidden = 0 AND LOWER(name) IN (${placeholders})`
      ).all(workspaceId, ...missingChiefNames) as Agent[];
      readmitted = readmitted.map(agent => ({
        ...agent,
        config: enrichAgentConfigFromWorkspace(agent.config ? JSON.parse(agent.config) : {}),
        taskStats: taskStatsByAgent.get(agent.name) || {
          total: 0, assigned: 0, in_progress: 0, quality_review: 0, done: 0, completed: 0,
        },
      }));
    }
    const merged = mergePaperclipAgents([...agentsWithStats, ...readmitted], paperclipAgents);

    return NextResponse.json({
      agents: merged,
      total: merged.length >= countRow.total ? merged.length : countRow.total,
      page: Math.floor(offset / limit) + 1,
      limit
    });
  } catch (error) {
    logger.error({ err: error }, 'GET /api/agents error');
    return NextResponse.json({ error: 'Failed to fetch agents' }, { status: 500 });
  }
}

/**
 * POST /api/agents - Create a new agent
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const db = getDatabase();
    const workspaceId = auth.user.workspace_id ?? 1;
    const validated = await validateBody(request, createAgentSchema);
    if ('error' in validated) return validated.error;
    const body = validated.data;

    const {
      name,
      openclaw_id,
      role,
      session_key,
      soul_content,
      status = 'offline',
      config = {},
      template,
      gateway_config,
      write_to_gateway,
      provision_openclaw_workspace,
      openclaw_workspace_path,
      runtime_type,
    } = body;

    const openclawId = (openclaw_id || name || 'agent')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    // Resolve template if specified
    let finalRole = role;
    let finalConfig: Record<string, any> = { ...config };
    if (template) {
      const tpl = getTemplate(template);
      if (tpl) {
        const builtConfig = buildAgentConfig(tpl, (gateway_config || {}) as any);
        finalConfig = { ...builtConfig, ...finalConfig };
        if (!finalRole) finalRole = tpl.config.identity?.theme || tpl.type;
      }
    } else if (gateway_config) {
      finalConfig = { ...finalConfig, ...(gateway_config as Record<string, any>) };
    }

    if (!name || !finalRole) {
      return NextResponse.json({ error: 'Name and role are required' }, { status: 400 });
    }

    // Check if agent name already exists
    const existingAgent = db
      .prepare('SELECT id FROM agents WHERE name = ? AND workspace_id = ?')
      .get(name, workspaceId);
    if (existingAgent) {
      return NextResponse.json({ error: 'Agent name already exists' }, { status: 409 });
    }

    if (provision_openclaw_workspace) {
      if (!appConfig.openclawStateDir) {
        return NextResponse.json(
          { error: 'OPENCLAW_STATE_DIR is not configured; cannot provision OpenClaw workspace' },
          { status: 500 }
        );
      }

      const workspacePath = openclaw_workspace_path
        ? path.resolve(openclaw_workspace_path)
        : resolveWithin(appConfig.openclawStateDir, path.join('workspaces', openclawId));

      try {
        await runOpenClaw(
          ['agents', 'add', openclawId, '--workspace', workspacePath, '--non-interactive'],
          { timeoutMs: 20000 }
        );
      } catch (provisionError: any) {
        logger.error({ err: provisionError, openclawId, workspacePath }, 'OpenClaw workspace provisioning failed');
        return NextResponse.json(
          { error: provisionError?.message || 'Failed to provision OpenClaw agent workspace' },
          { status: 502 }
        );
      }
    }
    
    const now = Math.floor(Date.now() / 1000);
    
    const stmt = db.prepare(`
      INSERT INTO agents (
        name, role, session_key, soul_content, status,
        created_at, updated_at, config, workspace_id, runtime_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const dbResult = stmt.run(
      name,
      finalRole,
      session_key,
      soul_content,
      status,
      now,
      now,
      JSON.stringify(finalConfig),
      workspaceId,
      runtime_type || null
    );

    const agentId = dbResult.lastInsertRowid as number;

    // Provision Hermes profile directory if runtime_type is hermes
    if (runtime_type === 'hermes') {
      try {
        const { mkdirSync, writeFileSync, existsSync: fsExists } = require('node:fs')
        const profileDir = path.join(appConfig.homeDir, '.hermes', 'profiles', name)
        if (!fsExists(profileDir)) {
          mkdirSync(profileDir, { recursive: true })
          // Write config.yaml with model from agent config or default
          const model = finalConfig.model || 'claude-sonnet-4-6'
          const provider = finalConfig.provider || 'anthropic'
          writeFileSync(
            path.join(profileDir, 'config.yaml'),
            `model: ${model}\nprovider: ${provider}\ntoolsets:\n- all\nmax_turns: 100\n`,
          )
          // Write SOUL.md if soul_content provided
          if (soul_content) {
            writeFileSync(path.join(profileDir, 'SOUL.md'), soul_content)
          }
          logger.info({ agentName: name, profileDir }, 'Provisioned Hermes profile directory')
        }
      } catch (err) {
        logger.warn({ err, agentName: name }, 'Failed to provision Hermes profile (non-fatal)')
      }
    }

    // Log activity
    db_helpers.logActivity(
      'agent_created',
      'agent',
      agentId,
      auth.user.username,
      `Created agent: ${name} (${finalRole})${template ? ` from template: ${template}` : ''}`,
      {
        name,
        role: finalRole,
        status,
        session_key,
        template: template || null
      },
      workspaceId
    );
    
    // Fetch the created agent
    const createdAgent = db
      .prepare('SELECT * FROM agents WHERE id = ? AND workspace_id = ?')
      .get(agentId, workspaceId) as Agent;
    const parsedAgent = {
      ...createdAgent,
      config: JSON.parse(createdAgent.config || '{}'),
      taskStats: { total: 0, assigned: 0, in_progress: 0, quality_review: 0, done: 0, completed: 0 }
    };

    // Broadcast to SSE clients
    eventBus.broadcast('agent.created', parsedAgent);

    // Write to gateway config if requested
    if (write_to_gateway && finalConfig) {
      try {
        await writeAgentToConfig({
          id: openclawId,
          name,
          ...(finalConfig.model && { model: finalConfig.model }),
          ...(finalConfig.identity && { identity: finalConfig.identity }),
          ...(finalConfig.sandbox && { sandbox: finalConfig.sandbox }),
          ...(finalConfig.tools && { tools: finalConfig.tools }),
          ...(finalConfig.subagents && { subagents: finalConfig.subagents }),
          ...(finalConfig.memorySearch && { memorySearch: finalConfig.memorySearch }),
        });

        const ipAddress = request.headers.get('x-forwarded-for') || 'unknown';
        logAuditEvent({
          action: 'agent_gateway_create',
          actor: auth.user.username,
          actor_id: auth.user.id,
          target_type: 'agent',
          target_id: agentId as number,
          detail: { name, openclaw_id: openclawId, template: template || null },
          ip_address: ipAddress,
        });
      } catch (gwErr: any) {
        logger.error({ err: gwErr }, 'Gateway write-back failed');
        return NextResponse.json({ 
          agent: parsedAgent,
          warning: `Agent created in MC but gateway write failed: ${gwErr.message}`
        }, { status: 201 });
      }
    }

    return NextResponse.json({ agent: parsedAgent }, { status: 201 });
  } catch (error) {
    logger.error({ err: error }, 'POST /api/agents error');
    return NextResponse.json({ error: 'Failed to create agent' }, { status: 500 });
  }
}

/**
 * PUT /api/agents - Update agent status (bulk operation for status updates)
 */
export async function PUT(request: NextRequest) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const db = getDatabase();
    const workspaceId = auth.user.workspace_id ?? 1;
    const body = await request.json();

    // Handle single agent update or bulk updates
    if (body.name) {
      // Single agent update
      const { name, status, last_activity, config, session_key, soul_content, role } = body;
      
      const agent = db
        .prepare('SELECT * FROM agents WHERE name = ? AND workspace_id = ?')
        .get(name, workspaceId) as Agent;
      if (!agent) {
        return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
      }
      
      const now = Math.floor(Date.now() / 1000);
      
      // Build dynamic update query
      const fieldsToUpdate = [];
      const params: any[] = [];
      
      if (status !== undefined) {
        fieldsToUpdate.push('status = ?');
        params.push(status);
        
        fieldsToUpdate.push('last_seen = ?');
        params.push(now);
      }
      
      if (last_activity !== undefined) {
        fieldsToUpdate.push('last_activity = ?');
        params.push(last_activity);
      }
      
      if (config !== undefined) {
        fieldsToUpdate.push('config = ?');
        params.push(JSON.stringify(config));
      }
      
      if (session_key !== undefined) {
        fieldsToUpdate.push('session_key = ?');
        params.push(session_key);
      }
      
      if (soul_content !== undefined) {
        fieldsToUpdate.push('soul_content = ?');
        params.push(soul_content);
      }
      
      if (role !== undefined) {
        fieldsToUpdate.push('role = ?');
        params.push(role);
      }
      
      fieldsToUpdate.push('updated_at = ?');
      params.push(now);
      params.push(name, workspaceId);
      
      if (fieldsToUpdate.length === 1) { // Only updated_at
        return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
      }
      
      const stmt = db.prepare(`
        UPDATE agents 
        SET ${fieldsToUpdate.join(', ')}
        WHERE name = ? AND workspace_id = ?
      `);
      
      stmt.run(...params);
      
      // Log status change if status was updated
      if (status !== undefined && status !== agent.status) {
        db_helpers.logActivity(
          'agent_status_change',
          'agent',
          agent.id,
          name,
          `Agent status changed from ${agent.status} to ${status}`,
          {
            oldStatus: agent.status,
            newStatus: status,
            last_activity
          },
          workspaceId
        );
      }

      // Broadcast update to SSE clients
      eventBus.broadcast('agent.updated', {
        id: agent.id,
        name,
        ...(status !== undefined && { status }),
        ...(last_activity !== undefined && { last_activity }),
        ...(role !== undefined && { role }),
        updated_at: now,
      });

      return NextResponse.json({ success: true });
    } else {
      return NextResponse.json({ error: 'Agent name is required' }, { status: 400 });
    }
  } catch (error) {
    logger.error({ err: error }, 'PUT /api/agents error');
    return NextResponse.json({ error: 'Failed to update agent' }, { status: 500 });
  }
}
