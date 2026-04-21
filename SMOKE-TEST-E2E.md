# Mission Control — End-to-End Smoke-Test Checklist

Audience: Garfield on macOS. No prior Next.js / SQLite knowledge assumed.
Purpose: verify the UOS pipeline refactor end-to-end in ~15 minutes.

The pipeline we are verifying:

```
SOUL.md files  -->  seed-agents-from-soul.ts  -->  /api/agents/register  -->  agents table
                                                                               |
Cowork plugin  -->  plugin_post.log_activity() -->  /api/agent-actions  -->  agent_actions table
                                                                               |
                                  /api/hierarchy      /api/departments
                                  /api/plan           /api/reports/daily
                                  /api/reports/weekly /api/revenue
```

Each test below targets one seam. Run them in order. Every command is
copy-pasteable — no placeholders. Expected exit codes are `0` on success unless
stated otherwise.

---

## 0. Prerequisites

Open Terminal (Finder > Applications > Utilities > Terminal).

```bash
# 0.1 — Node must be >= 22. Exit 0 if pass.
node -v
# Expected: v22.x.x or newer.

# 0.2 — pnpm is preferred; npm works as a fallback. Exit 0 if pass.
pnpm -v || npm -v
# Expected: any version number.

# 0.3 — Python 3 (macOS Homebrew path is typical). Exit 0 if pass.
/opt/homebrew/bin/python3 --version || python3 --version
# Expected: Python 3.10+.

# 0.4 — Port 3000 must be free. Exit 1 is PASS here (port not in use).
lsof -nP -iTCP:3000 -sTCP:LISTEN
# Expected: no output. If something prints, kill it: `kill -9 <PID>`.

# 0.5 — Go to the project.
cd /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control

# 0.6 — Dependencies installed? If node_modules/.pnpm exists you're good.
#        Otherwise run the install. Exit 0 on success.
[ -d node_modules ] && echo "deps ok" || pnpm install
# Expected: "deps ok" OR a successful pnpm install run (~2-4 min first time).

# 0.7 — SQLite DB lives inside the project by default.
#        Path: .data/mission-control.db (auto-created on first dev server boot).
ls -la .data 2>/dev/null || echo "(.data will be created on first dev run — this is fine)"

# 0.8 — Env vars (all OPTIONAL). Document behavior when absent:
#   MINI_HIVE_URL / MINI_HIVE_KEY  — Supabase mirror. If unset, writes are local-only
#                                    and POST /api/agent-actions returns
#                                    mirror: { ok: false, note: "not_configured" }.
#                                    This is NOT a failure.
#   STRIPE_SECRET_KEY              — Revenue endpoint. If unset, /api/revenue
#                                    returns 200 with zeros + a "not set" note.
#                                    This is NOT a failure (see Test 9).
#   MC_TOKEN                       — Bearer for plugin_post.py. Not required locally.
#   MISSION_CONTROL_DB_PATH        — Override DB path. Leave unset for this checklist.
echo "MINI_HIVE_URL=${MINI_HIVE_URL:-(unset — local-only mode)}"
echo "STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY:+set}${STRIPE_SECRET_KEY:-(unset — zero revenue)}"
```

If any of 0.1–0.6 fails, stop and fix before moving on.

---

## 1. Start the dev server

Open a NEW terminal tab (keep this one running for the whole checklist).

```bash
cd /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control
pnpm run dev
```

Expected log lines (order may vary slightly):

```
> mission-control@2.0.1 dev
> pnpm run verify:node && next dev --hostname 127.0.0.1 --port 3000
  ▲ Next.js 16.x.x
  - Local:   http://127.0.0.1:3000
  - Network: ...
 ✓ Ready in <N>s
```

How to tell it's up: you see `✓ Ready`. Leave this tab open. All `curl`
commands below run from your FIRST terminal tab.

Exit code: the process stays running — Ctrl+C when done with the whole
checklist.

---

## 2. Test 1 — DB migrations ran

Smallest probe: hit the trivial hierarchy endpoint. If migrations failed, the
`agents` table columns (`department`, `hierarchy_level`, etc.) won't exist and
the query inside this route will throw a 500.

```bash
curl -sS -o /tmp/mc-hierarchy.json -w "HTTP %{http_code}\n" \
  http://127.0.0.1:3000/api/hierarchy
```

Expected: `HTTP 200`. Exit code 0.

Also:

```bash
cat /tmp/mc-hierarchy.json | head -c 400
```

Expected (truncated): a JSON object starting with `{"root":[{"level":"Owner"...`.
If you see `"error":"no such column: hierarchy_level"` or similar, migrations
did NOT run — stop here and check Section 14.

---

## 3. Test 2 — Seed agents from SOUL.md

This parses every `/Users/minihive/HIVE-AGENTS/<slug>/SOUL.md` file into the
12-field UOS Agent Identity shape and upserts one row per agent.

```bash
cd /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control
npx tsx scripts/seed-agents-from-soul.ts \
  --agents-dir=/Users/minihive/HIVE-AGENTS \
  --workspace-id=1
```

Expected console output (exact counts depend on how many SOUL.md files you
currently have — the script prints one line per agent):

```
[seed] agents dir = /Users/minihive/HIVE-AGENTS
[seed] workspace  = 1
[seed] found N SOUL.md files
[seeded|updated] <name> (Level <n>, <Level>, <role>)
... one line per agent ...
[ensured-static] Garfield Lawrence (Level 0, Owner, Owner)
[ensured-static] David (Level 1, Governor, Lead Agent / Executive Governor (HIVE-1))
[seed] done — seeded=<X> updated=<Y> skipped=<Z> (static rows: Garfield Lawrence, David)
```

Exit code: 0.

Verify the rows landed:

```bash
curl -sS http://127.0.0.1:3000/api/agents | python3 -c \
  "import sys,json; d=json.load(sys.stdin); \
   rows=d.get('agents') or d.get('rows') or d; \
   print('agents in DB:', len(rows) if isinstance(rows,list) else 'check payload shape')"
```

Expected: `agents in DB: N` where N >= 2 (at least Garfield + David; more if
you have other SOUL.md files).

---

## 4. Test 3 — log_activity writes to agent_actions

### 4a — Direct Python smoke test

```bash
/opt/homebrew/bin/python3 /Users/minihive/HIVE-AGENTS/cowork/plugin_post.py
```

Expected output (trailing ellipsis is just JSON pretty-print):

```
[plugin_post] smoke test -> http://localhost:3000/api/agent-actions
{
  "ok": true,
  "id": <n>,
  "mirror": { "ok": false, "note": "not_configured" },
  "row": { "agent_name": "cowork-smoke-test", "task": "Verify UOS endpoint",
           "status": "completed", ... }
}
```

Exit code: 0. `mirror.ok: false` with note `"not_configured"` is EXPECTED when
`MINI_HIVE_URL` is unset — not a failure.

### 4b — Direct curl POST (minimal valid body)

The 17-field UOS Agent Activity Log schema accepts the following. Only
`agent_name`, `task`, and `status` are required; everything else is optional.
The body below touches every one of the 17 fields in its minimum form, so you
can also use it as a reference for full payloads.

```bash
curl -sS -X POST http://127.0.0.1:3000/api/agent-actions \
  -H "Content-Type: application/json" \
  -w "\nHTTP %{http_code}\n" \
  -d '{
    "timestamp": "2026-04-21T14:00:00Z",
    "agent_name": "smoke-curl",
    "role": "smoke-tester",
    "department": "Product",
    "platform": "curl",
    "task": "E2E smoke write",
    "why": "Verify /api/agent-actions accepts a canonical 17-field body",
    "input_trigger": "SMOKE-TEST-E2E.md section 4b",
    "actions_taken": ["POST curl"],
    "output_produced": "one agent_actions row",
    "result": "written to local sqlite",
    "evidence_artifact": ["SMOKE-TEST-E2E.md"],
    "status": "completed",
    "kpi_affected": ["smoke_pass_rate"],
    "issues": [],
    "next_step": "Proceed to Test 4 verification",
    "handoff_to": "Garfield",
    "source_session": "smoke-test-e2e"
  }'
```

Expected: `HTTP 201` and a body like:

```json
{
  "ok": true,
  "id": <n>,
  "mirror": { "ok": false, "note": "not_configured" },
  "row": { "timestamp": 1745244000, "agent_name": "smoke-curl", ... }
}
```

Exit code: 0.

### 4c — Verify the writes are readable

```bash
curl -sS "http://127.0.0.1:3000/api/agent-actions?limit=5" | python3 -c \
  "import sys,json; d=json.load(sys.stdin); \
   rows=d.get('rows',[]); \
   print('source:', d.get('source')); \
   print('count:', len(rows)); \
   print('latest agent_name:', rows[0].get('agent_name') if rows else None)"
```

Expected:

```
source: local
count: 5          (or whatever you have; >= 2 after 4a+4b)
latest agent_name: smoke-curl     (or cowork-smoke-test, whichever ran last)
```

---

## 5. Test 4 — Agent registration

The register endpoint accepts BOTH the legacy shape (`name`, `role`,
`capabilities`, `framework`) and the new UOS 12-field shape (`agent_name`,
`hierarchy_level`, `department`, `reports_to`, ...). Both must succeed.

Note: `/api/agents/register` requires `viewer` role. On a local dev server
this is satisfied by the default dev token, so curl with no auth header works.
If you get 401, see Section 14.

### 5a — Legacy-shape body (backward-compat)

```bash
curl -sS -X POST http://127.0.0.1:3000/api/agents/register \
  -H "Content-Type: application/json" \
  -w "\nHTTP %{http_code}\n" \
  -d '{
    "name": "smoke-legacy",
    "role": "agent",
    "capabilities": ["smoke-test"],
    "framework": "curl"
  }'
```

Expected: `HTTP 201` (first run) or `HTTP 200` with `"registered": false`
(re-run / idempotent). Exit code: 0.

### 5b — Full UOS-shape body

```bash
curl -sS -X POST http://127.0.0.1:3000/api/agents/register \
  -H "Content-Type: application/json" \
  -w "\nHTTP %{http_code}\n" \
  -d '{
    "agent_name": "smoke-uos",
    "platform": "curl",
    "business_role": "agent",
    "hierarchy_level": "Worker",
    "department": "Product",
    "reports_to": "David",
    "responsible_for": ["smoke coverage"],
    "not_responsible_for": ["production traffic"],
    "primary_kpis": ["smoke_pass_rate"],
    "required_outputs": ["green smoke log"],
    "default_status_format": "[START x] -> [ACTION y] -> [RESULT z]",
    "handoff_targets": ["David"],
    "role": "agent"
  }'
```

Expected: `HTTP 201` (first run) or `HTTP 200` (idempotent). The response body
must contain `agent.department: "Product"` and `agent.hierarchy_level:
"Worker"`. Exit code: 0.

---

## 6. Test 5 — Plan widget reads live execution board

```bash
curl -sS http://127.0.0.1:3000/api/plan | python3 -c \
  "import sys,json; d=json.load(sys.stdin); s=d.get('sprint',{}); \
   print('name:', s.get('name')); \
   print('source_path:', s.get('source_path')); \
   print('day:', s.get('day_number'),'/',s.get('total_days')); \
   print('lanes:', [l.get('name') for l in s.get('lanes',[])])"
```

Expected:

```
name: 12-Day Execution Board
source_path: /Users/minihive/HIVE-AGENTS/12-DAY-EXECUTION-BOARD.md
day: <1-12> / 12
lanes: ['Lane A — Realtor', 'Lane B — Roofer/Home Services']
```

Expected failure mode (file missing): if
`/Users/minihive/HIVE-AGENTS/12-DAY-EXECUTION-BOARD.md` does not exist, the
endpoint returns `HTTP 500` with JSON `{"error": "execution board not found",
"path": "/Users/minihive/HIVE-AGENTS/12-DAY-EXECUTION-BOARD.md"}`. That's a
graceful failure, not a crash. Exit code 0 for curl either way; parse the
JSON to tell.

---

## 7. Test 6 — Hierarchy widget

```bash
curl -sS http://127.0.0.1:3000/api/hierarchy | python3 -c \
  "import sys,json; d=json.load(sys.stdin); \
   print('root names:', [n['name'] for n in d.get('root',[])]); \
   lv=d.get('levels',{}); \
   counts={k:len(v) for k,v in lv.items()}; \
   print('level counts:', counts); \
   print('unknown count:', len(d.get('unknown',[]))); \
   total = sum(counts.values()) + len(d.get('unknown',[])); \
   print('agents total (levels+unknown):', total)"
```

Expected:

```
root names: ['Garfield Lawrence', 'David']
level counts: {'Owner': >=1, 'Governor': >=1, 'Chief': N, 'Lead': N, 'Worker': N}
unknown count: <small>
agents total (levels+unknown): == (count you saw in Test 2)
```

The root must contain Garfield (Owner) and David (Governor). The sum of all
level counts plus the `unknown` bucket must equal the total agents in the DB.

---

## 8. Test 7 — Department lanes

```bash
curl -sS http://127.0.0.1:3000/api/departments | python3 -c \
  "import sys,json; d=json.load(sys.stdin); \
   deps=d.get('departments',[]); \
   names=[x['department'] for x in deps]; \
   print('departments:', names); \
   for x in deps: \
       sb=x.get('status_breakdown',{}); \
       tot=x.get('total_actions',0); \
       s=sum(sb.values()); \
       print(f'  {x[\"department\"]}: total={tot} sum(status_breakdown)={s} match={tot==s}')"
```

Expected: the first 6 entries in exact canonical UOS order:

```
departments: ['Product', 'Proof', 'Content', 'Distribution', 'Recon', 'Community'(, 'Unassigned')]
  Product: total=<n> sum(status_breakdown)=<n> match=True
  Proof:   total=<n> sum(status_breakdown)=<n> match=True
  Content: total=<n> sum(status_breakdown)=<n> match=True
  Distribution: total=<n> sum(status_breakdown)=<n> match=True
  Recon:   total=<n> sum(status_breakdown)=<n> match=True
  Community: total=<n> sum(status_breakdown)=<n> match=True
  Unassigned: ... (only if some rows have no department)
```

Every row's `match=True`. `"Unassigned"` only appears when non-empty and
is always appended to the tail, never among the first 6.

---

## 9. Test 8 — Daily / Weekly reports

### 9a — Daily API

```bash
curl -sS -o /tmp/mc-daily.json -w "HTTP %{http_code}\n" \
  http://127.0.0.1:3000/api/reports/daily
head -c 400 /tmp/mc-daily.json
```

Expected: `HTTP 200` and a body starting with:

```
{"date":"YYYY-MM-DD","generated_at":"...","departments":[{"department":"Product",...
```

### 9b — Weekly API

```bash
curl -sS -o /tmp/mc-weekly.json -w "HTTP %{http_code}\n" \
  http://127.0.0.1:3000/api/reports/weekly
head -c 400 /tmp/mc-weekly.json
```

Expected: `HTTP 200`. Body contains a `departments` array similar to the
daily report with week-scoped totals.

### 9c — Browser visual check

Open in Chrome/Safari:

- `http://localhost:3000/reports/daily`
- `http://localhost:3000/reports/weekly`

Expected: both pages render (no red error overlay, no blank page). Each shows
one block per department, with status counts and recent tasks.

---

## 10. Test 9 — Revenue endpoint graceful fallback

With `STRIPE_SECRET_KEY` unset (the default for a fresh local dev):

```bash
curl -sS http://127.0.0.1:3000/api/revenue
echo
```

Expected: `HTTP 200` (curl exit 0) and exactly this shape (order may vary):

```json
{"allTime":0,"month":0,"today":0,"yesterday":0,"sevenDay":0,"goal":2500,"remaining":2500,"note":"STRIPE_SECRET_KEY not set — revenue data not yet populated"}
```

The `note` field is the tell that the graceful fallback ran. NOT an error.

---

## 11. Test 10 — Full dashboard loads

Open `http://localhost:3000` in Chrome.

1. Open DevTools (Cmd+Option+I) → Console tab.
2. Cmd+Shift+R to hard-refresh.

Expected:

- Console: no red errors. Yellow warnings about React DevTools / hydration are
  acceptable; red 500/502/`Uncaught` entries are NOT.
- Network tab: every `/api/...` request returns 200 (or 304). No 5xx.
- Widgets visible: hierarchy chart, department lanes, plan/sprint block,
  revenue goal, recent agent actions, reports links.

---

## 12. Pass criteria checklist

All of the following must be true. If any single line fails, the refactor is
NOT done — investigate via Section 14 before claiming green.

- [ ] 0.x — Node >= 22, port 3000 free, deps installed.
- [ ] 1   — `pnpm run dev` reaches `✓ Ready`.
- [ ] 2   — `GET /api/hierarchy` returns HTTP 200 (migrations ran).
- [ ] 3   — `seed-agents-from-soul.ts` prints `[seed] done` with >0 seeded or updated, and both `[ensured-static]` lines for Garfield + David.
- [ ] 4a  — `plugin_post.py` prints `"ok": true` with an integer `id`.
- [ ] 4b  — curl POST to `/api/agent-actions` returns HTTP 201 + `ok: true`.
- [ ] 4c  — GET `/api/agent-actions?limit=5` returns `"source":"local"` and >= 2 rows.
- [ ] 5a  — legacy-shape register returns HTTP 201 or 200.
- [ ] 5b  — UOS-shape register returns HTTP 201/200 with `department` + `hierarchy_level` echoed back.
- [ ] 6   — `/api/plan` returns `sprint.name == "12-Day Execution Board"` and correct `source_path`.
- [ ] 7   — `/api/hierarchy` root = `[Garfield Lawrence, David]`, level sums add up.
- [ ] 8   — `/api/departments` returns the 6 canonical departments in exact order; every `total_actions == sum(status_breakdown)`.
- [ ] 9   — `/api/reports/daily` + `/api/reports/weekly` return HTTP 200 and their `/reports/daily` + `/reports/weekly` pages render in the browser.
- [ ] 10  — `/api/revenue` returns HTTP 200 with zeros + "STRIPE_SECRET_KEY not set" note.
- [ ] 11  — `http://localhost:3000` loads in Chrome with no red console errors and no 5xx in the Network tab.

---

## 13. Known sandbox issues (not bugs)

If you ever see a stack trace like:

```
Error: /lib64/ld-linux-x86-64.so.2: ELF file ... invalid
```

...that is the `better-sqlite3` native binding failing to load on a **Linux**
host (e.g., a CI sandbox or a remote build agent compiled for a different
architecture). It is IRRELEVANT on your Mac. On macOS `pnpm install` compiles
`better-sqlite3` against Darwin/arm64 (Apple Silicon) and loads cleanly.
If you ever do see this on the Mac, it means you copied a `node_modules`
folder from another machine — fix with:

```bash
cd /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control
rm -rf node_modules
pnpm install
```

---

## 14. If something fails

For each test, check in this order:

| Test | First place to look | Likely file / env |
|------|---------------------|-------------------|
| 0.x  | Terminal output of `node -v`, `pnpm -v`, `lsof` | Install Node 22+ via `brew install node@22` |
| 1    | The dev-server terminal tab | `package.json` scripts, `src/lib/config.ts` for `dbPath` |
| 2    | Dev-server terminal for migration errors on boot | `src/lib/migrations.ts`, `.data/mission-control.db` (delete to reset) |
| 3    | Script's own stderr | `scripts/seed-agents-from-soul.ts`, `/Users/minihive/HIVE-AGENTS/*/SOUL.md` parseability |
| 4a   | Python error text | `/Users/minihive/HIVE-AGENTS/cowork/plugin_post.py`, env `MC_AGENT_ACTIONS_URL` |
| 4b   | Dev-server terminal, response body | `src/app/api/agent-actions/route.ts`, `src/lib/uos.ts` zod schema |
| 4c   | Same endpoint, GET branch | Same file, `agent_actions` table |
| 5a/b | 401 = auth; 400 = body shape | `src/app/api/agents/register/route.ts`, `src/lib/auth.ts` |
| 6    | `source_path` in response | `src/app/api/plan/route.ts`, file `/Users/minihive/HIVE-AGENTS/12-DAY-EXECUTION-BOARD.md` |
| 7    | Empty `root`? | `src/lib/uos.ts` `UOS_STATIC_HIERARCHY_ROOT`, re-run Test 3 |
| 8    | Missing dept? | `src/app/api/departments/route.ts`, `src/lib/uos.ts` `UOS_DEPARTMENTS` |
| 9    | 500? | `src/app/api/reports/daily/route.ts`, `src/app/api/reports/weekly/route.ts`, DB has `agent_actions` rows |
| 10   | Non-200 or missing note | `src/app/api/revenue/route.ts`, env `STRIPE_SECRET_KEY` |
| 11   | Browser console + Network tab | Click the red request; inspect the failing widget under `src/components/dashboard/widgets/` |

Server logs live in the dev-server terminal tab you started in Section 1. For
SQLite inspection:

```bash
sqlite3 /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control/.data/mission-control.db \
  ".tables"
sqlite3 /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control/.data/mission-control.db \
  "SELECT name, hierarchy_level, department FROM agents LIMIT 20;"
sqlite3 /Users/minihive/HIVE-LIBRARY/40-TOOLS/mission-control/.data/mission-control.db \
  "SELECT id, agent_name, department, status FROM agent_actions ORDER BY id DESC LIMIT 10;"
```

---

## Green-light gate

If every box in Section 12 is checked — dev server up, migrations applied,
SOUL.md seeder ran clean, `log_activity` and `/api/agent-actions` both write
to local SQLite, `/api/agents/register` accepts legacy and UOS bodies,
`/api/plan` parses the 12-Day Execution Board, `/api/hierarchy` roots on
Garfield + David, `/api/departments` returns the 6 canonical lanes with
balanced status counts, daily/weekly reports render, `/api/revenue` soft-fails
with zeros, and `localhost:3000` loads clean in Chrome — Mission Control is
done. Ship it.
