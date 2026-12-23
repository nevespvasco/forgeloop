import { useMemo, useState } from 'react'
import { DataTable, KpiChart, StatCard, type DataTableColumn, type DataTableSort } from 'aifactory-ui'
import type { RunSummary } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { api } from '@/api'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { PageHeader } from '@/components/PageHeader'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { SpendMeters } from '@/components/SpendMeters'
import { allowanceRows } from '@/lib/allowance'
import { change, dailySeries, formatChange, groupRuns, splitPeriods, topN, totalsOf, type Group, type GroupBy, type Period, type Totals } from '@/lib/analytics'
import { formatCount, formatDuration } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { shortNumber } from '@/lib/usageInsights'
import { dayTick, deltaOf, factoryLines, niceYTicks, OTHER_COLOR, SERIES_COLORS } from '@/kit/usage'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { ScoresSection } from './ScoresSection'
import './usage.css'

type Metric = 'cost' | 'tokens' | 'runs'
const METRIC_LABEL: Record<Metric, string> = { cost: 'Cost', tokens: 'Tokens', runs: 'Runs' }
const valueOf = (t: Totals, metric: Metric): number => (metric === 'cost' ? t.costUsd : metric === 'tokens' ? t.tokens : t.runs)
const valueOfRun = (run: RunSummary, metric: Metric): number =>
  metric === 'cost' ? (run.usage?.costUsd ?? 0) : metric === 'tokens' ? (run.usage ? run.usage.inputTokens + run.usage.outputTokens : 0) : 1
const formatMetric = (n: number, metric: Metric): string => (metric === 'cost' ? formatUsd(n) : formatCount(Math.round(n)))

/** Where the cost, tokens and time went: today against the daily limits, the period day by day, and who used it. */
export function UsagePage() {
  useDocumentTitle('Usage · Forgeloop')
  const [period, setPeriod] = useState<Period>('30d')
  const [by, setBy] = useState<GroupBy>('factory')
  const [metric, setMetric] = useState<Metric>('cost')
  const [sort, setSort] = useState<DataTableSort | null>(null)
  const projects = useCatalog((s) => s.projects.data)
  const finished = useRuns((s) => s.finishedTick)
  const { data, error, loading, reload } = useAsync(() => api.runs.list({ archived: 'include' }), [finished])
  const today = useAsync(() => api.spend.today(), [finished])
  const allowance = useAsync(() => api.spend.allowance(), [finished])

  const model = useMemo(() => {
    if (!data) return undefined
    const now = Date.now()
    const { current, previous, since } = splitPeriods(data, period, now)
    const names = new Map(projects.map((p) => [p.id, p.name]))
    const groups = topN(groupRuns(current, by, (id) => (id ? (names.get(id) ?? 'Deleted project') : 'No project')), 8)
    return { since, runs: current, current: totalsOf(current), previous: totalsOf(previous), series: dailySeries(current, period, now), groups }
  }, [data, period, by, projects])

  // Cost with nothing priced would be an empty chart: show tokens instead, and say so with the switch.
  const shownMetric: Metric = metric === 'cost' && model && model.current.pricedRuns === 0 ? 'tokens' : metric
  const lines = useMemo(() => (model ? factoryLines(model.runs, model.series, (run) => valueOfRun(run, shownMetric)) : []), [model, shownMetric])
  const dayValues = useMemo(() => (model ? model.series.map((p) => valueOf(p, shownMetric)) : []), [model, shownMetric])
  const ticks = useMemo(() => niceYTicks(Math.max(...dayValues, 0)), [dayValues])
  const labels = useMemo(() => (model ? model.series.map((p) => dayTick(p.day)) : []), [model])
  const colorOf = (label: string): string => SERIES_COLORS[lines.findIndex((l) => l.label === label)] ?? OTHER_COLOR

  // A provider's own line says something new only when it has a limit of its own.
  const limited = (today.data?.providers ?? []).filter((p) => p.limit.maxCostUsd !== undefined || p.limit.maxTokens !== undefined)

  // A provider paid by use has nothing to show until it has a limit; a subscription says when its figures arrive.
  const allowances = (allowance.data ?? []).filter((a) => a.billing === 'subscription' || allowanceRows(a, Date.now()).length > 0)

  const columns: DataTableColumn<Group>[] = [
    {
      id: 'name',
      header: by === 'factory' ? 'Factory' : by === 'model' ? 'Model' : 'Project',
      width: '38%',
      cell: (g) => (
        <span className="usage-name">
          <span className="usage-dot" style={{ background: by === 'factory' ? colorOf(g.label) : SERIES_COLORS[0] }} aria-hidden="true" />
          {g.label}
        </span>
      ),
      sortValue: (g) => g.label
    },
    { id: 'runs', header: 'Runs', cell: (g) => formatCount(Math.round(g.runs)), sortValue: (g) => g.runs },
    { id: 'tokens', header: 'Tokens', cell: (g) => formatCount(Math.round(g.tokens)), sortValue: (g) => g.tokens },
    { id: 'cost', header: 'Cost', cell: (g) => (g.pricedRuns > 0 ? formatUsd(g.costUsd) : '–'), sortValue: (g) => g.costUsd }
  ]

  return (
    <div className="page usage">
      <PageHeader title="Usage" subtitle="Read from the runs kept here. Nothing leaves this machine." />

      <div className="page__inner usage__body">
        <SettingsBlock title="Today" action={<Button size="sm" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Change limits</Button>}>
          {today.error && !today.data ? <ErrorState compact title="Could not read what was used today" message={today.error} onRetry={today.reload} /> : null}
          {today.data ? (
            <div className="usage-today">
              <SpendMeters line={today.data.all} />
              {limited.map((line) => <div key={line.providerId}><h3 className="usage-today__name">{line.name}</h3><SpendMeters line={line} /></div>)}
            </div>
          ) : today.loading ? <SkeletonBlock rows={2} label="Loading what was used today" /> : null}
          {allowances.length > 0 ? (
            <div className="usage-today">{allowances.map((a) => <AllowanceMeter key={a.providerId} allowance={a} showName />)}</div>
          ) : allowance.error ? <ErrorState compact title="Could not read what your providers allow" message={allowance.error} onRetry={allowance.reload} /> : null}
        </SettingsBlock>

        <div className="usage__section-head">
          <h2>Over time</h2>
          <Segmented<Period> size="sm" label="Period" value={period} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: '90d', label: '90 days' }]} onChange={setPeriod} />
        </div>
        {error && !data ? <ErrorState title="Could not load usage" message={error} onRetry={reload} /> : null}
        {loading && !data ? <SkeletonBlock rows={8} label="Loading usage" /> : null}
        {model && model.current.runs === 0 && model.previous.runs === 0 ? (
          <EmptyState icon="barChart" title="No runs in this period" description="Start a factory and its tokens, cost and time show up here.">
            <Button onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
          </EmptyState>
        ) : null}

        {model && (model.current.runs > 0 || model.previous.runs > 0) ? (
          <>
            <div className="usage-tiles">
              <StatCard label="Runs" color={SERIES_COLORS[0]} value={model.current.runs} format={(n) => formatCount(Math.round(n))} data={model.series.map((p) => p.runs)} animate={false} {...deltaProps(change(model.current.runs, model.previous.runs), model.current.runs, 'good-up')} />
              <StatCard label="Tokens" color={SERIES_COLORS[1]} value={model.current.tokens} format={(n) => formatCount(Math.round(n))} data={model.series.map((p) => p.tokens)} animate={false} {...deltaProps(change(model.current.tokens, model.previous.tokens), model.current.tokens, 'good-up')} />
              <StatCard label="Cost" color={SERIES_COLORS[2]} value={model.current.costUsd} format={formatUsd} data={model.series.map((p) => p.costUsd)} animate={false} {...deltaProps(change(model.current.costUsd, model.previous.costUsd), model.current.costUsd, 'bad-up')} />
              <StatCard label="Time" color={SERIES_COLORS[3]} value={model.current.durationMs} format={formatDuration} data={model.series.map((p) => p.durationMs)} animate={false} {...deltaProps(change(model.current.durationMs, model.previous.durationMs), model.current.durationMs, 'bad-up')} />
            </div>
            {model.current.pricedRuns < model.current.runs ? (
              <p className="faint usage__note">{model.current.runs - model.current.pricedRuns} of {model.current.runs} runs had no price (a subscription or an unpriced model), so cost is a lower bound.</p>
            ) : null}

            <section className="usage__section" aria-label="Per day">
              <div className="usage__section-head">
                <h2>Per day</h2>
                <Segmented<Metric> size="sm" label="Show per day" value={shownMetric} options={(['cost', 'tokens', 'runs'] as const).map((m) => ({ value: m, label: METRIC_LABEL[m] }))} onChange={setMetric} />
              </div>
              <KpiChart
                title={`${METRIC_LABEL[shownMetric]} per day`}
                value={formatMetric(valueOf(model.current, shownMetric), shownMetric)}
                series={lines.length > 0 ? lines : [{ id: 'none', label: METRIC_LABEL[shownMetric], color: SERIES_COLORS[0], values: dayValues }]}
                labels={labels}
                yTicks={ticks}
                formatValue={(v) => (shownMetric === 'cost' ? formatUsd(v) : shortNumber(v))}
                footer={lines.map((l) => l.label).join(' · ')}
                width="full"
                className="usage-kpi"
              />
            </section>

            <section className="usage__section" aria-label="Breakdown">
              <div className="usage__section-head">
                <h2>Who used it</h2>
                <Segmented<GroupBy> size="sm" label="Group by" value={by} options={[{ value: 'factory', label: 'Factory' }, { value: 'model', label: 'Model' }, { value: 'project', label: 'Project' }]} onChange={setBy} />
              </div>
              <DataTable<Group> className="usage-table" columns={columns} rows={model.groups} getRowId={(g) => g.key} sort={sort} onSortChange={setSort} />
              {by === 'model' ? <p className="faint usage__note">A run that used several models is shared evenly between them.</p> : null}
            </section>

            <ScoresSection since={model.since} tick={finished} />
          </>
        ) : null}
      </div>
    </div>
  )
}

function deltaProps(fraction: number | undefined, value: number, kind: 'good-up' | 'bad-up'): { delta?: NonNullable<ReturnType<typeof deltaOf>>; deltaCaption?: string } {
  const delta = deltaOf(fraction, formatChange(fraction, value > 0), kind)
  return delta ? { delta, deltaCaption: 'vs the period before' } : {}
}
