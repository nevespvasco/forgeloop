import { useMemo, useState } from 'react'
import { DataTable, KpiChart, StatCard, type DataTableColumn, type DataTableSort } from 'aifactory-ui'
import type { ProviderAllowance, SpendReport } from '@shared/spend'
import type { RunSummary } from '@shared/domain'
import { formatUsd } from '@shared/domain-helpers'
import { api } from '@/api'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { SpendMeters } from '@/components/SpendMeters'
import { dockRows } from '@/lib/allowance'
import { change, dailySeries, formatChange, groupRuns, splitPeriods, topN, totalsOf, type Group, type GroupBy, type Period, type Totals } from '@/lib/analytics'
import { formatCount, formatDuration } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { shortNumber } from '@/lib/usageInsights'
import { dayTick, deltaOf, factoryLines, niceYTicks, OTHER_COLOR, SERIES_COLORS } from '@/kit/usage'
import { useSettingsTarget } from '../settings/settingsTarget'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { ScoresSection } from './ScoresSection'
import { useMinuteNow } from './useMinuteNow'
import './usage.css'

type Metric = 'cost' | 'tokens' | 'runs'
const METRIC_LABEL: Record<Metric, string> = { cost: 'Cost', tokens: 'Tokens', runs: 'Runs' }
const valueOf = (t: Totals, metric: Metric): number => (metric === 'cost' ? t.costUsd : metric === 'tokens' ? t.tokens : t.runs)
const valueOfRun = (run: RunSummary, metric: Metric): number =>
  metric === 'cost' ? (run.usage?.costUsd ?? 0) : metric === 'tokens' ? (run.usage ? run.usage.inputTokens + run.usage.outputTokens : 0) : 1
const formatMetric = (n: number, metric: Metric): string => (metric === 'cost' ? formatUsd(n) : formatCount(Math.round(n)))

/** Where the cost, tokens and time went: the period in figures and day by day, who used it, and what is left of every limit. */
export function UsagePage() {
  useDocumentTitle('Usage · Forgeloop')
  const [period, setPeriod] = useState<Period>('30d')
  const [by, setBy] = useState<GroupBy>('factory')
  const [metric, setMetric] = useState<Metric>('cost')
  const [sort, setSort] = useState<DataTableSort | null>(null)
  const projects = useCatalog((s) => s.projects.data)
  const finished = useRuns((s) => s.finishedTick)
  const { data, error, loading, reload } = useAsync(() => api.runs.list({ archived: 'include' }), [finished])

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

  const empty = model !== undefined && model.current.runs === 0 && model.previous.runs === 0
  const shown = model && !empty ? model : undefined

  return (
    <div className="page usage">
      <PageHeader
        title="Usage"
        actions={
          <Button
            onClick={() => {
              useSettingsTarget.getState().openLimits()
              navigate({ page: 'settings', section: 'providers' })
            }}
          >
            Change limits
          </Button>
        }
      >
        <Segmented<Period> size="sm" label="Period" value={period} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: '90d', label: '90 days' }]} onChange={setPeriod} />
      </PageHeader>

      <div className="page__body usage__body">
        <p className="usage__note">Read from the runs kept here. Nothing leaves this machine.</p>
        {error && !data ? <ErrorState title="Could not load usage" message={error} onRetry={reload} /> : null}
        {loading && !data ? <SkeletonBlock rows={8} label="Loading usage" /> : null}
        {empty ? (
          <EmptyState icon="barChart" title="No runs in this period" description="Start a factory and its tokens, cost and time show up here.">
            <Button onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
          </EmptyState>
        ) : null}

        {shown ? (
          <>
            <div>
              <div className="usage-tiles">
                <StatCard label="Runs" color={SERIES_COLORS[0]} value={shown.current.runs} format={(n) => formatCount(Math.round(n))} data={shown.series.map((p) => p.runs)} animate={false} {...deltaProps(change(shown.current.runs, shown.previous.runs), shown.current.runs, 'good-up')} />
                <StatCard label="Tokens" color={SERIES_COLORS[1]} value={shown.current.tokens} format={(n) => formatCount(Math.round(n))} data={shown.series.map((p) => p.tokens)} animate={false} {...deltaProps(change(shown.current.tokens, shown.previous.tokens), shown.current.tokens, 'good-up')} />
                <StatCard label="Cost" color={SERIES_COLORS[2]} value={shown.current.costUsd} format={formatUsd} data={shown.series.map((p) => p.costUsd)} animate={false} {...deltaProps(change(shown.current.costUsd, shown.previous.costUsd), shown.current.costUsd, 'bad-up')} />
                <StatCard label="Time" color={SERIES_COLORS[3]} value={shown.current.durationMs} format={formatDuration} data={shown.series.map((p) => p.durationMs)} animate={false} {...deltaProps(change(shown.current.durationMs, shown.previous.durationMs), shown.current.durationMs, 'bad-up')} />
              </div>
              {shown.current.pricedRuns < shown.current.runs ? (
                <p className="usage__note">{shown.current.runs - shown.current.pricedRuns} of {shown.current.runs} runs had no price (a subscription or an unpriced model), so cost is a lower bound.</p>
              ) : null}
            </div>

            <section aria-label="Per day">
              <div className="usage__head">
                <h2>Per day</h2>
                <Segmented<Metric> size="sm" label="Show per day" value={shownMetric} options={(['cost', 'tokens', 'runs'] as const).map((m) => ({ value: m, label: METRIC_LABEL[m] }))} onChange={setMetric} />
              </div>
              <KpiChart
                title={`${METRIC_LABEL[shownMetric]} per day`}
                value={formatMetric(valueOf(shown.current, shownMetric), shownMetric)}
                series={lines.length > 0 ? lines : [{ id: 'none', label: METRIC_LABEL[shownMetric], color: SERIES_COLORS[0], values: dayValues }]}
                labels={labels}
                yTicks={ticks}
                formatValue={(v) => (shownMetric === 'cost' ? formatUsd(v) : shortNumber(v))}
                footer={lines.map((l) => l.label).join(' · ')}
                width="full"
                className="usage-kpi"
              />
            </section>
          </>
        ) : null}

        <div className={shown ? 'usage-pair' : undefined}>
          {shown ? (
            <section aria-label="Breakdown">
              <div className="usage__head">
                <h2>Who used it</h2>
                <Segmented<GroupBy> size="sm" label="Group by" value={by} options={[{ value: 'factory', label: 'Factory' }, { value: 'model', label: 'Model' }, { value: 'project', label: 'Project' }]} onChange={setBy} />
              </div>
              <DataTable<Group> className="usage-table" columns={columns} rows={shown.groups} getRowId={(g) => g.key} sort={sort} onSortChange={setSort} />
              {by === 'model' ? <p className="usage__note">A run that used several models is shared evenly between them.</p> : null}
            </section>
          ) : null}
          <Limits tick={finished} />
        </div>

        {shown ? <ScoresSection since={shown.since} tick={finished} /> : null}
      </div>
    </div>
  )
}

/** Today against the limits for all providers, then every provider's windows and when they reset: used up and close ones first. */
function Limits({ tick }: { tick: unknown }) {
  const today = useAsync(() => api.spend.today(), [tick])
  const allowance = useAsync(() => api.spend.allowance(), [tick])
  const now = useMinuteNow()
  const { shown, quiet } = useMemo(() => orderAllowances(allowance.data ?? [], today.data, now), [allowance.data, today.data, now])
  return (
    <section aria-label="Limits">
      <div className="usage__head"><h2>Limits</h2></div>
      <div className="usage-limits">
        {today.data ? (
          <div>
            <h3>All providers today</h3>
            <SpendMeters line={today.data.all} />
          </div>
        ) : today.error ? <ErrorState compact title="Could not read what was used today" message={today.error} onRetry={today.reload} /> : <SkeletonBlock rows={2} label="Loading what was used today" />}
        {allowance.error && !allowance.data ? <ErrorState compact title="Could not read what your providers allow" message={allowance.error} onRetry={allowance.reload} /> : null}
        {shown.map((a) => <AllowanceMeter key={a.providerId} allowance={a} showName />)}
        {quiet.length > 0 ? <p className="usage__note">No limit to show for {quiet.map((a) => a.name).join(', ')}.</p> : null}
      </div>
    </section>
  )
}

/** The order of `dockRows`, then subscriptions with no figures yet. `quiet` have no window at all: paid by use, with no limit set. */
function orderAllowances(all: readonly ProviderAllowance[], today: SpendReport | undefined, now: number): { shown: ProviderAllowance[]; quiet: ProviderAllowance[] } {
  const tokens = new Map((today?.providers ?? []).flatMap((p) => (p.providerId ? [[p.providerId, p.tokens] as const] : [])))
  const rank = new Map(dockRows(all, tokens, now).map((row, index) => [row.providerId, index]))
  const sorted = [...all].sort((a, b) => (rank.get(a.providerId) ?? Infinity) - (rank.get(b.providerId) ?? Infinity) || 0)
  const says = (a: ProviderAllowance): boolean => a.windows.length > 0 || a.billing === 'subscription'
  return { shown: sorted.filter(says), quiet: sorted.filter((a) => !says(a)) }
}

function deltaProps(fraction: number | undefined, value: number, kind: 'good-up' | 'bad-up'): { delta?: NonNullable<ReturnType<typeof deltaOf>>; deltaCaption?: string } {
  const delta = deltaOf(fraction, formatChange(fraction, value > 0), kind)
  return delta ? { delta, deltaCaption: 'vs the period before' } : {}
}
