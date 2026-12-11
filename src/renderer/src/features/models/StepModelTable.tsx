import { useMemo } from 'react'
import type { Factory } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { firstReadyProvider } from '@shared/model-strategy'
import { DataTable } from '@/components/DataTable'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { stepModelPlan, tierOptionLabel } from '@/lib/modelStrategy'
import { useLevels } from '@/lib/useLevels'
import { KIND_META } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import './models.css'

type FactoryModels = Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels'>>

interface Props {
  factory: FactoryModels
  /** Names the table for assistive technology. */
  label: string
  /** Set to make the tier column editable (Steps tab). */
  onTierChange?(stepId: string, tier: ModelTier | undefined): void
}

/** Which provider and model each model step of a factory will use, and why. */
export function StepModelTable({ factory, label, onTierChange }: Props) {
  const providers = useCatalog((s) => s.providers)
  const settings = useCatalog((s) => s.settings)
  const loadProviders = useCatalog((s) => s.loadProviders)
  const levels = useLevels()
  const rows = useMemo(
    () =>
      stepModelPlan({
        factory,
        providerTierModels: settings.data?.providerTierModels,
        autoProviderId: firstReadyProvider(providers.data)?.id,
        defaultProviderId: settings.data?.defaultProviderId,
        providers: providers.data,
        levels
      }),
    [factory, settings.data, providers.data, levels]
  )

  if ((providers.state === 'loading' || providers.state === 'idle') && providers.data.length === 0) return <SkeletonBlock rows={3} label="Loading providers" />
  if (providers.state === 'error' && providers.data.length === 0)
    return <ErrorState compact title="Could not load providers" message={providers.error ?? 'Unknown error'} onRetry={() => void loadProviders()} />
  if (rows.length === 0) return <EmptyState compact icon="layers" title="No model steps yet" description="Add a step to see which model it will use." />

  return (
    <DataTable dense className="step-models" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Step</th>
          <th scope="col">Tier</th>
          <th scope="col">Uses</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const auto = row.kindTier ? `Auto (${KIND_META[row.kind].label}: ${tierOptionLabel(row.kindTier, levels).toLowerCase()})` : 'Auto (kind mapping)'
          return (
            <tr key={`${row.parent ?? ''}/${row.id}`}>
              <th scope="row" className="step-models__step">
                <span className="truncate">{row.parent ? `${row.parent} › ` : ''}{row.title}</span>
                <span className="faint step-models__kind">{KIND_META[row.kind].label}</span>
              </th>
              <td>
                <div className="step-models__tier">
                {onTierChange ? (
                  <Select
                    aria-label={`Tier for ${row.title}`}
                    value={row.tier ?? ''}
                    onChange={(e) => onTierChange(row.id, (e.target.value || undefined) as ModelTier | undefined)}
                  >
                    <option value="">{auto}</option>
                    {levels.map((level) => (
                      <option key={level.id} value={level.id}>{level.label}</option>
                    ))}
                  </Select>
                ) : (
                  <span className={row.tier ? '' : 'faint'}>{row.tier ? tierOptionLabel(row.tier, levels) : 'Auto'}</span>
                )}
                {row.tierReason ? <span className="faint step-models__note">{row.tierReason}</span> : null}
                </div>
              </td>
              <td className="mono step-models__uses">
                {row.label}
                {row.escalation ? (
                  <span className="step-models__escalation">
                    <Icon name="loop" size={12} /> From pass {row.escalation.after + 1}: {row.escalation.label}
                  </span>
                ) : null}
              </td>
              <td className="step-models__why">
                <span className="muted">{row.reason}</span>
                {row.problem ? (
                  <span className="step-models__problem" role="note"><Icon name="alert" size={12} /> {row.problem}</span>
                ) : null}
                {row.notes.map((note) => (
                  <span key={note} className="step-models__note faint" role="note">{note}</span>
                ))}
                {row.escalation ? (
                  <>
                    <span className="muted step-models__note">Later passes: {row.escalation.reason}</span>
                    {row.escalation.problem ? (
                      <span className="step-models__problem" role="note"><Icon name="alert" size={12} /> {row.escalation.problem}</span>
                    ) : null}
                    {row.escalation.notes.filter((n) => !row.notes.includes(n)).map((note) => (
                      <span key={`esc-${note}`} className="step-models__note faint" role="note">{note}</span>
                    ))}
                  </>
                ) : null}
              </td>
            </tr>
          )
        })}
      </tbody>
    </DataTable>
  )
}
