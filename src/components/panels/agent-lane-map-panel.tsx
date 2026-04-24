'use client'

const lanes = [
  {
    lane: 'Governor',
    owner: 'David / Brian',
    agents: 'Brian, David, Codex, Claude, Hermes',
    duty: 'Decide priorities, dispatch work, keep taskboard truth clean.',
    issue: 'HIV-66',
    proof: 'Owner can see today, blockers, and shipped proof without asking.',
  },
  {
    lane: 'Realtor Proof',
    owner: 'Phoenix / Proof',
    agents: 'Proof, Mark, Steve',
    duty: 'Finish the 1351 flagship demo before realtor outreach scales.',
    issue: 'HIV-68',
    proof: 'Hero plus 3 room assets, no placeholders, browser proof.',
  },
  {
    lane: 'Roofer Revenue',
    owner: 'Bill / Herald',
    agents: 'Bill, Outreach, Recon',
    duty: 'Source leads, build proof-ready queue, send, monitor replies.',
    issue: 'HIV-69',
    proof: 'Verified, proof-ready, sent, reply, and failure counts daily.',
  },
  {
    lane: 'Automation',
    owner: 'Forge / Operations',
    agents: 'Operations, WorkflowConversion',
    duty: 'n8n triggers, launchd, cron, Paperclip, Mission Control uptime.',
    issue: 'HIV-70',
    proof: 'Dry runs, exported workflows, service health, rollback notes.',
  },
  {
    lane: 'Conversion',
    owner: 'Sterling / Revenue',
    agents: 'Revenue, Steve, Mark',
    duty: 'Checkout, onboarding, delivery SOP, proof reuse, customer handoff.',
    issue: 'HIV-71',
    proof: 'Buy-now path, intake, delivery checklist, customer-ready copy.',
  },
]

export function AgentLaneMapPanel() {
  return (
    <section className="mx-4 mt-4 rounded-lg border border-border bg-card">
      <div className="border-b border-border px-5 py-4">
        <p className="text-[11px] font-semibold uppercase tracking-normal text-void-amber">HIVE owner map</p>
        <div className="mt-1 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Agent Lanes</h1>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              Curated revenue roles for the two cashflow pipelines. The full agent list stays below for tooling, but these are the lanes that matter today.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-emerald-300">Paperclip: HIV-66</span>
            <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1 text-amber-300">Taskboard is source of truth</span>
          </div>
        </div>
      </div>

      <div className="grid gap-px bg-border md:grid-cols-2 xl:grid-cols-5">
        {lanes.map((lane) => (
          <article key={lane.issue} className="bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-foreground">{lane.lane}</h2>
                <p className="mt-1 text-xs font-medium text-void-amber">{lane.owner}</p>
              </div>
              <span className="rounded border border-border bg-secondary/40 px-2 py-1 text-[11px] text-muted-foreground">{lane.issue}</span>
            </div>
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-normal text-muted-foreground">Agents</dt>
                <dd className="mt-1 text-foreground">{lane.agents}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-normal text-muted-foreground">Duty</dt>
                <dd className="mt-1 text-muted-foreground">{lane.duty}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-normal text-muted-foreground">Proof</dt>
                <dd className="mt-1 text-muted-foreground">{lane.proof}</dd>
              </div>
            </dl>
          </article>
        ))}
      </div>
    </section>
  )
}
