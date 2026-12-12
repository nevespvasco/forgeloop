import { BreakdownChart, Button, CostWaterfall, Meter, StatCard, TrendChart } from '@nevespvasco/dark-ui-kit'
import { api } from '../api'
import { useLoad } from '../hooks'
import { usageCostSteps } from '../lib/cost'
import { usageView, type UsageView as UsageModel } from '../lib/usage'

const money = (usd: number): string => `$${usd.toFixed(2)}`
const tokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)))

/** Series colours: never the accent, which is kept for what a person can press (ADR-0019). */
const SERIES = ['var(--info)', 'var(--success)', 'var(--warning)', 'var(--text-muted)', 'var(--text-faint)']

/** What the agent spent: today, the last days as charts, where it went (projects, task runs against fixes), and the allowance windows. */
export function UsageView({ onOpenTask }: { onOpenTask(task: { projectId: string; taskId: string }): void }) {
  const history = useLoad(() => api.work.usage())
  const today = useLoad(() => api.spend.today())
  const allowance = useLoad(() => api.spend.allowance())
  const reload = (): void => void Promise.all([history.reload(), today.reload(), allowance.reload()])
  const view: UsageModel | undefined = history.data ? usageView(history.data) : undefined

  return (
    <>
      <header className="ap-head">
        <h1>Usage</h1>
        <Button size="sm" onClick={reload}>Refresh</Button>
      </header>

      {history.loading ? <p className="ap-muted" role="status">Loading the last 30 days…</p> : null}
      {history.error ? <p role="alert" className="ap-card">Could not read the usage history: {history.error}</p> : null}
      {view && view.empty ? <p className="ap-card ap-muted">Nothing was spent in the last 30 days. The charts fill in after the first task runs.</p> : null}

      {view && !view.empty ? (
        <>
          <section className="ap-stats" aria-label="Summary">
            {view.stats.map((s, i) => (
              <StatCard
                key={s.id}
                label={s.label}
                value={s.value}
                format={s.unit === 'usd' ? money : tokens}
                data={s.data}
                chart={s.chart}
                color={SERIES[i % SERIES.length]}
                {...(s.delta ? { delta: s.delta } : {})}
                {...(s.deltaCaption ? { deltaCaption: s.deltaCaption } : {})}
              />
            ))}
          </section>

          {history.data?.loop ? (
            <section aria-label="How the loop is doing" className="ap-card">
              <strong>The loop</strong>
              <p className="ap-faint">
                {history.data.loop.merged} of {history.data.loop.tasks} tasks merged ({history.data.loop.firstPass} with no fix needed), {history.data.loop.blocked} blocked.
                Fix runs: {history.data.loop.fixRuns.checks} for checks, {history.data.loop.fixRuns.review} for reviews, {history.data.loop.fixRuns.merge} after a merge.
                {history.data.loop.highRisk > 0 ? ` ${history.data.loop.highRisk} with high risk.` : ''}
              </p>
            </section>
          ) : null}

          <TrendChart
            className="ap-trend"
            title="Spend per day"
            ranges={view.ranges}
            defaultRange="7d"
            defaultType="bar"
            formatValue={money}
            color={SERIES[0]}
            metrics={view.metrics.map((m) => ({ label: m.label, value: m.unit === 'usd' ? money(m.value) : m.unit === 'tokens' ? tokens(m.value) : m.value.toLocaleString('en'), data: m.data }))}
            labels={{ empty: 'Nothing was spent in this range.' }}
          />

          <BreakdownChart
            className="ap-breakdown"
            title="Where it went, last 7 days"
            formatNumber={money}
            segments={view.projectSegments.map((p, i) => ({ id: p.id, label: p.name, color: SERIES[i % SERIES.length] as string }))}
            rows={view.lastWeek}
            rowHeader="Day"
            totalHeader="Spent"
          />

          <CostWaterfall
            className="ap-cost"
            title="Where 30 days went"
            subtitle="Per project, with the tasks that cost most inside it"
            steps={history.data ? usageCostSteps(history.data) : []}
            autoPlay={false}
            live={false}
            defaultMode="cost"
            formatDuration={() => ''}
            labels={{ done: 'Last 30 days', columns: { step: 'Project and task', in: 'In', out: 'Out', cost: 'Cost', time: '' } }}
            emptyLabel="Nothing was spent in the last 30 days."
          />

          <section className="ap-card" aria-label="Costliest tasks">
            <h2>Costliest tasks, last 30 days</h2>
            <table className="ap-table">
              <thead>
                <tr><th>Task</th><th>Project</th><th>Runs</th><th>Tokens</th><th>Fixes</th><th>Cost</th></tr>
              </thead>
              <tbody>
                {view.topTasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <button type="button" className="ap-row-link" onClick={() => onOpenTask({ projectId: t.projectId, taskId: t.taskId })} aria-label={`Open ${t.taskId}`}>
                        <strong>{t.taskId}</strong> <span className="ap-muted">{t.title}</span>
                      </button>
                    </td>
                    <td>{t.project}</td>
                    <td>{t.runs}</td>
                    <td>{tokens(t.tokens)}</td>
                    <td>{t.fixShare > 0 ? `${Math.round(t.fixShare * 100)}%` : '–'}</td>
                    <td>{money(t.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}

      <section className="ap-card" aria-label="Allowance windows">
        <h2>Allowance windows</h2>
        {allowance.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
        {allowance.error ? <p role="alert">Could not read the allowance: {allowance.error}</p> : null}
        {allowance.data && allowance.data.length === 0 ? <p className="ap-muted">No provider reports a window yet. It appears after the first run.</p> : null}
        <ul className="ap-list">
          {allowance.data?.map((a) => (
            <li key={a.providerId}>
              <strong>{a.name}</strong>
              {a.windows.length === 0 ? <p className="ap-faint">Nothing reported.</p> : null}
              {a.windows.map((w) => (
                <Meter
                  key={`${w.kind}-${w.label ?? ''}`}
                  label={`${a.name} ${w.kind}${w.label ? ` ${w.label}` : ''}`}
                  value={Math.min(w.usedFraction ?? 0, 1)}
                  max={1}
                  warnAt={0.8}
                  caption={`${w.kind}${w.label ? ` · ${w.label}` : ''}`}
                  trailing={`${Math.round((w.usedFraction ?? 0) * 100)}%${w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString()}` : ''}${w.stale ? ' · out of date' : ''}`}
                />
              ))}
            </li>
          ))}
        </ul>
      </section>

      <section className="ap-card" aria-label="Today by provider">
        <h2>Today by provider</h2>
        {today.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
        {today.error ? <p role="alert">Could not read today's usage: {today.error}</p> : null}
        {today.data ? (
          <table className="ap-table">
            <thead><tr><th>Provider</th><th>Runs</th><th>Tokens</th><th>Cost</th></tr></thead>
            <tbody>
              {[today.data.all, ...today.data.providers].map((line) => (
                <tr key={line.providerId ?? 'all'}>
                  <td>{line.name}</td>
                  <td>{line.runs}</td>
                  <td>{line.tokens.toLocaleString()}{line.unpricedTokens > 0 ? <span className="ap-faint"> ({line.unpricedTokens.toLocaleString()} unpriced)</span> : null}</td>
                  <td>{money(line.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  )
}
