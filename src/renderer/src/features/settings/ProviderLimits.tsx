import type { ProviderConfig } from '@shared/domain'
import { globalCeilings, providerLimit, type SpendLine } from '@shared/spend'
import { api } from '@/api'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { Button, IconButton } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Field, Segmented, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { LimitInput } from '@/components/LimitInput'
import { MoreOptions } from '@/components/MoreOptions'
import { Skeleton } from '@/components/Skeleton'
import { SpendMeters } from '@/components/SpendMeters'
import { pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { FALLBACK_MODEL, type parsePriceRows, type PriceRow } from '@/lib/pricing'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'

interface Props {
  draft: ProviderConfig
  isNew: boolean
  onChange(patch: Partial<ProviderConfig>): void
  priceRows: PriceRow[]
  onPriceRowsChange(rows: PriceRow[]): void
  priced: ReturnType<typeof parsePriceRows>
  models: string[]
}

/** How this provider is billed, its own daily limits (saved with the provider), what it used today, and its prices. */
export function ProviderLimits({ draft, isNew, onChange, priceRows, onPriceRowsChange, priced, models }: Props) {
  const finished = useRuns((s) => s.finishedTick)
  const today = useAsync(() => (isNew ? Promise.resolve(undefined) : api.spend.today()), [finished, isNew, draft.id])
  const allowance = useAsync(() => (isNew ? Promise.resolve(undefined) : api.spend.allowance()), [finished, isNew, draft.id])
  const used = today.data?.providers.find((p) => p.providerId === draft.id)
  const mine = allowance.data?.find((a) => a.providerId === draft.id)
  const line: SpendLine = { ...(used ?? { costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0 }), scope: 'provider', providerId: draft.id, name: draft.name, limit: providerLimit(draft) }
  // A provider's own limit cannot be looser than the one for all providers (ADR-0058).
  const ceilings = globalCeilings(useCatalog((s) => s.settings.data))
  return (
    <>
      <Field label="Billed" hint="With a subscription, reported costs do not count against a dollar limit.">
        {() => (
          <Segmented
            label="How this provider is billed"
            value={draft.billing ?? 'unset'}
            options={[{ value: 'unset', label: 'Not set' }, { value: 'metered', label: 'Per token' }, { value: 'subscription', label: 'Subscription' }]}
            onChange={(billing) => onChange({ billing: billing === 'unset' ? undefined : billing })}
          />
        )}
      </Field>
      {mine ? (
        <AllowanceMeter allowance={mine} />
      ) : allowance.error ? (
        <ErrorState compact title="Could not read what this provider allows" message={allowance.error} onRetry={allowance.reload} />
      ) : allowance.loading ? (
        <Skeleton width="60%" height={28} />
      ) : null}

      <section className="settings-part" aria-labelledby="provider-daily-heading">
        <h3 id="provider-daily-heading">Daily limits</h3>
        <div className="form-row">
          <Field label="Cost per day (USD)">
            {(id) => <LimitInput id={id} label="The daily cost limit" prefix="$" value={draft.dailyBudgetUsd} placeholder="No limit" ceilings={ceilings} onCommit={(dailyBudgetUsd) => onChange({ dailyBudgetUsd })} />}
          </Field>
          <Field label="Tokens per day" hint="Input and output together.">
            {(id) => <LimitInput id={id} label="The daily token limit" integer value={draft.dailyMaxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(dailyMaxTokens) => onChange({ dailyMaxTokens })} />}
          </Field>
        </div>
        <p className="field__hint">For this provider alone, from midnight. A run that would use it is refused once a limit is reached.</p>
        {draft.dailyBudgetUsd !== undefined && !draft.pricing ? (
          <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />}>The cost limit counts nothing until you add prices below. The token limit always counts.</Callout>
        ) : null}
        {isNew ? null : today.error ? (
          <ErrorState compact title="Could not read what this provider used today" message={today.error} onRetry={today.reload} />
        ) : today.data ? (
          <SpendMeters line={line} />
        ) : null}
      </section>

      <MoreOptions
        label="Prices"
        changed={[priceRows.length > 0 ? `${pluralize(priceRows.length, 'price')} set` : 'None set, so cost is not estimated']}
        issue={priced.valid ? undefined : 'Some prices need fixing'}
      >
        <PriceTable rows={priceRows} onChange={onPriceRowsChange} errors={priced.errors} models={models} />
      </MoreOptions>
    </>
  )
}

/** Rows with a model id and the two prices. A `*` row is the fallback for any model without its own row. */
function PriceTable({ rows, onChange, errors, models }: { rows: PriceRow[]; onChange(rows: PriceRow[]): void; errors: ReturnType<typeof parsePriceRows>['errors']; models: string[] }) {
  const patch = (index: number, change: Partial<PriceRow>): void => onChange(rows.map((r, i) => (i === index ? { ...r, ...change } : r)))
  const hasFallback = rows.some((r) => r.model.trim() === FALLBACK_MODEL)
  const unpriced = models.filter((m) => !rows.some((r) => r.model.trim() === m))
  const priceCell = (row: PriceRow, index: number, key: 'input' | 'output', name: string, example: string) => (
    <td>
      <TextInput
        className="input--number"
        aria-label={`${name} price per million tokens for ${row.model || `row ${index + 1}`}`}
        aria-invalid={errors[index]?.[key] ? true : undefined}
        inputMode="decimal"
        value={row[key]}
        placeholder={example}
        onChange={(e) => patch(index, { [key]: e.target.value })}
      />
      {errors[index]?.[key] ? <p className="field__error" role="alert">{errors[index]?.[key]}</p> : null}
    </td>
  )
  return (
    <>
      <p className="field__hint">US dollars per million tokens. Used to estimate what a run costs and to enforce cost limits.</p>
      {rows.length > 0 ? (
        <table className="pricing">
          <caption className="sr-only">Price per million tokens by model</caption>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Input<span className="sr-only"> $ per million tokens</span></th>
              <th scope="col">Output<span className="sr-only"> $ per million tokens</span></th>
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td>
                  {row.model.trim() === FALLBACK_MODEL ? (
                    <span className="pricing__model-all" aria-label={`Model for row ${index + 1}: all other models`}>All other models</span>
                  ) : (
                    <TextInput mono aria-label={`Model for row ${index + 1}`} aria-invalid={errors[index]?.model ? true : undefined} value={row.model} placeholder="model id" spellCheck={false} list="pricing-models" onChange={(e) => patch(index, { model: e.target.value })} />
                  )}
                  {errors[index]?.model ? <p className="field__error" role="alert">{errors[index]?.model}</p> : null}
                </td>
                {priceCell(row, index, 'input', 'Input', '3')}
                {priceCell(row, index, 'output', 'Output', '15')}
                <td><IconButton icon="trash" variant="danger" label={`Remove price row ${index + 1}`} size="sm" onClick={() => onChange(rows.filter((_, i) => i !== index))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <datalist id="pricing-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
      <div className="settings-line">
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, { model: unpriced[0] ?? '', input: '', output: '' }])}>Add a model</Button>
        {!hasFallback ? <Button size="sm" onClick={() => onChange([...rows, { model: FALLBACK_MODEL, input: '', output: '' }])}>Add one price for all other models</Button> : null}
      </div>
    </>
  )
}
