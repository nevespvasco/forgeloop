import { useMemo, useState } from 'react'
import { DataTable, KpiChart, StatCard, UsageMeter, type DataTableColumn, type DataTableSort } from '@nevespvasco/dark-ui-kit'
import type { RunSummary } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { api } from '@/api'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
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

  const report = today.data?.all
  const meters = report
    ? ([
        { id: 'cost' as const, name: 'Cost today', used: report.costUsd, limit: report.limit.maxCostUsd, unit: 'USD', format: (n: number) => formatUsd(n) },
        { id: 'tokens' as const, name: 'Tokens today', used: report.tokens, limit: report.limit.maxTokens, unit: 'tokens', format: (n: number) => shortNumber(n) }
      ])
    : []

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
      <PageHeader title="Usage" subtitle="What your runs cost in tokens, money and time. Read from local run history: nothing leaves this machine.">
        <div className="usage__controls">
          <Segmented<Period> size="sm" label="Period" value={period} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: '90d', label: '90 days' }]} onChange={setPeriod} />
        </div>
      </PageHeader>

      <div className="page__inner usage__body">
        {today.error && !today.data ? <ErrorState compact title="Could not read today's spending" message={today.error} onRetry={today.reload} /> : null}
        {meters.length > 0 ? (
          <section className="usage-today" aria-label="Today">
            {meters.map((m) =>
              m.limit !== undefined && m.limit > 0 ? (
                <UsageMeter
                  key={m.id}
                  className="usage-meter-card"
                  name={m.name}
                  description={`${report?.runs ?? 0} ${report?.runs === 1 ? 'run' : 'runs'} since midnight`}
                  unit={m.unit}
                  periods={[{ id: 'today', label: 'Today', used: m.used, limit: m.limit, breakdown: [], daily: dayValuesFor(model?.series, m.id) }]}
                  formatNumber={(n) => m.format(n)}
                  duration={0}
                  labels={{ upgrade: 'Change daily limits' }}
                  onUpgrade={() => navigate({ page: 'settings', section: 'providers' })}
                />
              ) : (
                <StatCard key={m.id} className="usage-meter-card" label={m.name} value={m.used} format={m.format} animate={false} deltaCaption="no daily limit" />
              )
            )}
          </section>
        ) : null}
        {report && report.unpricedTokens > 0 ? <p className="faint usage__note">{formatCount(report.unpricedTokens)} tokens today had no price, so cost is a lower bound.</p> : null}

        {error && !data ? <ErrorState title="Could not load usage" message={error} onRetry={reload} /> : null}
        {loading && !data ? <SkeletonBlock rows={8} label="Loading usage" /> : null}
        {model && model.current.runs === 0 && model.previous.runs === 0 ? (
          <EmptyState icon="barChart" title="No runs in this period" description="Start a factory and its tokens, cost and time show up here." />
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
                <h2>By</h2>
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

function dayValuesFor(series: readonly { costUsd: number; tokens: number }[] | undefined, id: 'cost' | 'tokens'): number[] {
  return (series ?? []).slice(-14).map((p) => (id === 'cost' ? p.costUsd : p.tokens))
}

function deltaProps(fraction: number | undefined, value: number, kind: 'good-up' | 'bad-up'): { delta?: NonNullable<ReturnType<typeof deltaOf>>; deltaCaption?: string } {
  const delta = deltaOf(fraction, formatChange(fraction, value > 0), kind)
  return delta ? { delta, deltaCaption: 'vs the period before' } : {}
}
