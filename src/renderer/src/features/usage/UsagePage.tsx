import { useMemo, useState } from 'react'
import { formatUsd } from '@shared/domain-helpers'
import { api } from '@/api'
import { EmptyValue } from '@/components/Bits'
import { DataTable } from '@/components/DataTable'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { PageHeader } from '@/components/PageHeader'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { dailySeries, groupRuns, splitPeriods, topN, totalsOf, type GroupBy, type Period, type Totals } from '@/lib/analytics'
import { formatCount, formatDuration, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { colorSlots } from '@/lib/usageInsights'
import { StatTile } from './StatTile'
import { DailyChart, ForecastTile, METRIC_LABEL, TodayMeters, valueOfPoint, type Metric } from './UsageCharts'
import './usage.css'

const valueOf = (t: Totals, metric: Metric): number => (metric === 'cost' ? t.costUsd : metric === 'tokens' ? t.tokens : t.runs)

/** Where the cost, tokens and time went: today against the daily limits, the period day by day, a forecast, and who used it. */
export function UsagePage() {
  useDocumentTitle('Usage · Forgeloop')
  const [period, setPeriod] = useState<Period>('30d')
  const [by, setBy] = useState<GroupBy>('factory')
  const [metric, setMetric] = useState<Metric>('cost')
  const projects = useCatalog((s) => s.projects.data)
  const finished = useRuns((s) => s.finishedTick)
  const { data, error, loading, reload } = useAsync(() => api.runs.list({ archived: 'include' }), [finished])
  const today = useAsync(() => api.spend.today(), [finished])

  const model = useMemo(() => {
    if (!data) return undefined
    const now = Date.now()
    const { current, previous } = splitPeriods(data, period, now)
    const names = new Map(projects.map((p) => [p.id, p.name]))
    const groups = topN(groupRuns(current, by, (id) => (id ? (names.get(id) ?? 'Deleted project') : 'No project')), 8)
    return { now, runs: current, current: totalsOf(current), previous: totalsOf(previous), series: dailySeries(current, period, now), groups }
  }, [data, period, by, projects])

  // Cost with nothing priced would be an empty chart: show tokens instead, and say so with the switch.
  const shownMetric: Metric = metric === 'cost' && model && model.current.pricedRuns === 0 ? 'tokens' : metric
  const max = model ? Math.max(...model.groups.map((g) => valueOf(g, shownMetric)), 0) : 0
  const factoryKeys = useMemo(() => (model ? groupRuns(model.runs, 'factory', () => '').filter((g) => valueOf(g, shownMetric) > 0).sort((a, b) => valueOf(b, shownMetric) - valueOf(a, shownMetric)).map((g) => g.label) : []), [model, shownMetric])
  const slots = useMemo(() => colorSlots(factoryKeys), [factoryKeys])
  const limit = shownMetric === 'cost' ? today.data?.all.limit.maxCostUsd : shownMetric === 'tokens' ? today.data?.all.limit.maxTokens : undefined

  return (
    <div className="page usage">
      <PageHeader title="Usage" subtitle="What your runs cost in tokens, money and time. Read from local run history: nothing leaves this machine.">
        <div className="usage__controls">
          <Segmented<Period> size="sm" label="Period" value={period} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: '90d', label: '90 days' }]} onChange={setPeriod} />
        </div>
      </PageHeader>

      <div className="page__inner usage__body">
      {today.error && !today.data ? (
        <ErrorState compact title="Could not read today's spending" message={today.error} onRetry={today.reload} />
      ) : (
        <TodayMeters report={today.data} />
      )}

      {error && !data ? <ErrorState title="Could not load usage" message={error} onRetry={reload} /> : null}
      {loading && !data ? <SkeletonBlock rows={8} label="Loading usage" /> : null}
      {model && model.current.runs === 0 && model.previous.runs === 0 ? (
        <EmptyState icon="barChart" title="No runs in this period" description="Start a factory and its tokens, cost and time show up here." />
      ) : null}

      {model && (model.current.runs > 0 || model.previous.runs > 0) ? (
        <>
          <dl className="usage-tiles">
            <StatTile label="Runs" slot={1} trend={model.series.map((p) => valueOfPoint(p, 'runs'))} value={model.current.runs} previous={model.previous.runs} format={(n) => formatCount(n)} />
            <StatTile label="Tokens" slot={2} trend={model.series.map((p) => valueOfPoint(p, 'tokens'))} value={model.current.tokens} previous={model.previous.tokens} metric="tokens" format={(n) => formatCount(Math.round(n))} />
            <StatTile label="Cost" slot={3} trend={model.series.map((p) => valueOfPoint(p, 'cost'))} value={model.current.costUsd} previous={model.previous.costUsd} metric="cost" format={formatUsd} />
            <StatTile label="Time" slot={4} trend={model.series.map((p) => p.durationMs)} value={model.current.durationMs} previous={model.previous.durationMs} format={formatDuration} />
          </dl>
          {model.current.pricedRuns < model.current.runs ? (
            <MetaRow tone="muted" items={[`${model.current.runs - model.current.pricedRuns} of ${pluralize(model.current.runs, 'run')} had no price (a subscription or an unpriced model), so cost is a lower bound.`]} />
          ) : null}

          <section className="usage__section" aria-label="Per day">
            <SectionHeading as="h2" aside={<Segmented<Metric> size="sm" label="Show per day" value={shownMetric} options={(['cost', 'tokens', 'runs'] as const).map((m) => ({ value: m, label: METRIC_LABEL[m] }))} onChange={setMetric} />}>Per day</SectionHeading>
            <DailyChart points={model.series} metric={shownMetric} runs={model.runs} keys={factoryKeys} slots={slots} {...(limit !== undefined ? { limit } : {})} />
            {shownMetric !== 'runs' ? <ForecastTile points={model.series} metric={shownMetric} /> : null}
          </section>

          <section className="usage__section" aria-label="Breakdown">
            <SectionHeading as="h2" aside={<Segmented<GroupBy> size="sm" label="Group by" value={by} options={[{ value: 'factory', label: 'Factory' }, { value: 'model', label: 'Model' }, { value: 'project', label: 'Project' }]} onChange={setBy} />}>By</SectionHeading>
            <DataTable className="usage-table" aria-label="Usage breakdown">
              <thead>
                <tr>
                  <th scope="col">{by === 'factory' ? 'Factory' : by === 'model' ? 'Model' : 'Project'}</th>
                  <th scope="col" className="usage-table__bar-col"><span className="sr-only">{METRIC_LABEL[shownMetric]} share</span></th>
                  <th scope="col" className="num">Runs</th>
                  <th scope="col" className="num">Tokens</th>
                  <th scope="col" className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {model.groups.map((g) => (
                  <tr key={g.key}>
                    <th scope="row" className="usage-table__name truncate">
                      <span className="usage-dot" data-slot={by === 'factory' ? (slots.get(g.label) ?? 'other') : 1} aria-hidden="true" /> {g.label}
                    </th>
                    <td className="usage-table__bar-col" data-slot={by === 'factory' ? (slots.get(g.label) ?? 'other') : 1}>
                      <span aria-hidden="true"><Meter label={`${g.label}: ${METRIC_LABEL[shownMetric]} share`} ratio={max === 0 ? 0 : valueOf(g, shownMetric) / max} level="neutral" /></span>
                    </td>
                    <td className="num">{formatCount(Math.round(g.runs))}</td>
                    <td className="num">{formatCount(Math.round(g.tokens))}</td>
                    <td className="num">{g.pricedRuns > 0 ? formatUsd(g.costUsd) : <EmptyValue label="no price" />}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            {by === 'model' ? <MetaRow tone="muted" items={['A run that used several models is shared evenly between them.']} /> : null}
          </section>
        </>
      ) : null}
      </div>
    </div>
  )
}
