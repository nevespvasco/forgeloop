import { useState } from 'react'
import { Disclosure, EmptyState, Meter, TrendChart } from 'aifactory-ui'
import type { ProviderAllowance, SpendLine, SpendReport } from '@shared/spend'
import type { LoopMetrics } from '@autopilot/shared/usage'
import { api } from '../api'
import { Button, ErrorNote, Loading, Page, PageHead, Section } from '../components/ui'
import { useLoad } from '../hooks'
import type { Route } from '../lib/route'
import { amount, money, tokenCount, usageView, windowLine, type UsageView as UsageModel } from '../lib/usage'
import { shownId } from '../lib/work'

/** How close the limits are, which is what holds work back, then what was spent and on what (ADR-0178). */
export function UsageView({ go }: { go(route: Route): void }) {
  const history = useLoad(() => api.work.usage())
  const today = useLoad(() => api.spend.today())
  const allowance = useLoad(() => api.spend.allowance())
  const [busy, setBusy] = useState(false)
  const reload = async (): Promise<void> => {
    setBusy(true)
    await Promise.all([history.reload(), today.reload(), allowance.reload()])
    setBusy(false)
  }
  const view = history.data ? usageView(history.data) : undefined
  return (
    <Page>
      <PageHead title="Usage" actions={<Button loading={busy} onClick={() => void reload()}>Refresh</Button>} />

      <Section title="Allowance windows" hint="How close each provider is to its limit. New tasks wait when there is too little room." card={false}>
        {allowance.error ? <ErrorNote title="Could not read the allowance" onRetry={() => void allowance.reload()}>{allowance.error}</ErrorNote> : null}
        {today.error ? <ErrorNote title="Could not read today's usage" onRetry={() => void today.reload()}>{today.error}</ErrorNote> : null}
        {allowance.loading || today.loading ? <Loading label="Loading the limits" lines={2} /> : <Limits allowance={allowance.error ? undefined : (allowance.data ?? [])} today={today.data} />}
      </Section>

      {history.error ? <ErrorNote title="Could not read the usage history" onRetry={() => void history.reload()}>{history.error}</ErrorNote> : null}
      {!view && !history.error ? <Loading label="Loading the last 30 days" lines={5} /> : null}
      {view?.empty ? <EmptyState className="ap-empty" title="Nothing was spent in the last 30 days" description="The numbers appear after the first task has run." action={<Button onClick={() => go({ view: 'work' })}>Go to Work</Button>} /> : null}
      {view && !view.empty ? <Spent view={view} go={go} /> : null}
      {history.data?.loop?.tasks ? <Results loop={history.data.loop} /> : null}
    </Page>
  )
}

/** One panel per provider: its windows, and what went through it today. */
function Limits({ allowance, today }: { /** Nothing when it could not be read: then no word is said about limits. */ allowance: readonly ProviderAllowance[] | undefined; today: SpendReport | undefined }) {
  const lines = today?.providers ?? []
  const ids = [...new Set([...(allowance ?? []).map((a) => a.providerId), ...lines.flatMap((l) => (l.providerId ? [l.providerId] : []))])]
  const now = Date.now()
  if (ids.length === 0) return allowance === undefined ? null : <div className="ap-panel"><p className="ap-panel__foot">No limit is known yet. A subscription reports its own after the first run.</p></div>
  return (
    <div className="ap-limits">
      {ids.map((id) => {
        const a = allowance?.find((x) => x.providerId === id)
        const line = lines.find((l) => l.providerId === id)
        return (
          <div className="ap-panel" key={id}>
            <div className="ap-panel__body">
              <h3>{a?.name ?? line?.name}</h3>
              {a?.windows.length ? (
                <ul className="ap-windows">
                  {a.windows.map((w) => {
                    const one = windowLine(w, now)
                    return (
                      <li key={`${w.kind}-${w.label ?? ''}`}>
                        <span>{one.title}</span>
                        <span className="ap-windows__text" data-tone={one.tone}>{one.text}</span>
                        {one.used !== undefined ? <Meter label={`${a.name}: ${one.title}`} value={one.used} max={1} warnAt={0.8} valueText={one.text} /> : null}
                      </li>
                    )
                  })}
                </ul>
              ) : allowance ? <p className="ap-muted">No limit reported.</p> : null}
              {line ? <p className="ap-muted">Today: {todayText(line)}</p> : null}
            </div>
          </div>
        )
      })}
      {today && lines.length > 1 ? <p className="ap-muted">All providers today: {todayText(today.all)}</p> : null}
    </div>
  )
}

function todayText(line: SpendLine): string {
  const limit = [line.limit.maxCostUsd !== undefined ? money(line.limit.maxCostUsd) : undefined, line.limit.maxTokens !== undefined ? `${tokenCount(line.limit.maxTokens)} tokens` : undefined].filter(Boolean).join(' and ')
  const unpriced = line.unpricedTokens > 0
  const cost = unpriced && line.costUsd === 0 ? undefined : money(line.costUsd)
  return `${line.runs} ${line.runs === 1 ? 'run' : 'runs'}, ${tokenCount(line.tokens)} tokens${cost ? `, ${cost}` : ''}.${limit ? ` The daily limit is ${limit}.` : ''}${unpriced ? (cost ? ` ${tokenCount(line.unpricedTokens)} of the tokens have no price, so they are not in the cost.` : ' Its models have no price, so there is no cost.') : ''}`
}

function Spent({ view, go }: { view: UsageModel; go(route: Route): void }) {
  const { measure } = view
  const priced = measure === 'usd'
  // A column of dashes would read as "no fixes"; it shows once some task has a cost recorded for them.
  const fixes = priced && view.topTasks.some((t) => t.fixShare > 0)
  return (
    <>
      <Section title={priced ? 'Spent' : 'Tokens used'} hint={`${view.summary.join(' ')}${view.ranges.some((r) => r.points.some((p) => p.previous !== undefined)) ? ' A grey bar is the same day of the period before.' : ''}`} card={false}>
        {!priced ? <p className="ap-muted">The models you use have no price per token, as in a subscription, so tokens are counted instead of dollars.</p> : null}
        <TrendChart
          className="ap-trend"
          title={priced ? 'Per day' : 'Tokens per day'}
          ranges={view.ranges}
          defaultRange="7d"
          defaultType="bar"
          formatValue={(n) => (priced ? money(n) : tokenCount(n))}
          color="var(--info)"
          labels={{ empty: 'Nothing was spent in this range.', lastPeriod: 'The days before' }}
        />
      </Section>

      <Section title="By project, last 30 days">
        <div className="ap-scroll">
          <table className="ap-table">
            <thead><tr><th scope="col">Project</th><th scope="col" className="ap-num">Runs</th><th scope="col" className="ap-num">Tokens in</th><th scope="col" className="ap-num">Tokens out</th>{priced ? <th scope="col" className="ap-num">Cost</th> : null}</tr></thead>
            <tbody>
              {view.projects.map((p) => (
                <tr key={p.id}><td>{p.name}</td><td className="ap-num">{p.runs}</td><td className="ap-num">{tokenCount(p.tokensIn)}</td><td className="ap-num">{tokenCount(p.tokensOut)}</td>{priced ? <td className="ap-num">{money(p.costUsd)}</td> : null}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <Disclosure className="ap-disclosure" summary="Day by day, last 7 days">
          <div className="ap-scroll">
            <table className="ap-table">
              <thead><tr><th scope="col">Day</th>{view.dayColumns.map((c) => <th scope="col" className="ap-num" key={c}>{c}</th>)}<th scope="col" className="ap-num">Total</th></tr></thead>
              <tbody>
                {view.days.map((d) => <tr key={d.id}><td>{d.label}</td>{d.values.map((v, i) => <td className="ap-num" key={view.dayColumns[i]}>{v ? amount(measure, v) : '–'}</td>)}<td className="ap-num">{amount(measure, d.total)}</td></tr>)}
              </tbody>
            </table>
          </div>
        </Disclosure>
      </Section>

      {view.topTasks.length ? (
        <Section title={`Tasks that ${priced ? 'cost' : 'used'} most, last 30 days`}>
          <div className="ap-scroll">
            <table className="ap-table">
              <thead><tr><th scope="col">Task</th><th scope="col" className="ap-num">Runs</th><th scope="col" className="ap-num">Tokens</th>{fixes ? <th scope="col" className="ap-num">Spent on fixes</th> : null}{priced ? <th scope="col" className="ap-num">Cost</th> : null}</tr></thead>
              <tbody>
                {view.topTasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <button type="button" className="ap-taskline__title" onClick={() => go({ view: 'work', task: { projectId: t.projectId, taskId: t.taskId } })}>{t.name}</button>
                      <span className="ap-item__hint">{[shownId(t.taskId), t.project].filter(Boolean).join(' · ')}</span>
                    </td>
                    <td className="ap-num">{t.runs}</td>
                    <td className="ap-num">{tokenCount(t.tokensIn + t.tokensOut)}</td>
                    {fixes ? <td className="ap-num">{t.fixShare > 0 ? `${Math.round(t.fixShare * 100)}%` : '–'}</td> : null}{priced ? <td className="ap-num">{money(t.costUsd)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}
    </>
  )
}

/** How well the work goes, over every task on the board. */
function Results({ loop }: { loop: LoopMetrics }) {
  const facts: [string, number][] = [
    ['Tasks', loop.tasks],
    ['Merged', loop.merged],
    ['Merged with no fix', loop.firstPass],
    ['Blocked', loop.blocked],
    ['Fixes for failing checks', loop.fixRuns.checks],
    ['Fixes after a review', loop.fixRuns.review],
    ['Fixes for the merge', loop.fixRuns.merge],
    ...(loop.highRisk > 0 ? [['With high risk', loop.highRisk] as [string, number]] : [])
  ]
  return (
    <Section title="How the work went" hint="Every task on the board, since the start.">
      <dl className="ap-facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    </Section>
  )
}
