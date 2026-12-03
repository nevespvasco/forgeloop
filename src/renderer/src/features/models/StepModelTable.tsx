import { useMemo } from 'react'
import type { Factory } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { stepModelPlan } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import './models.css'

type FactoryModels = Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy' | 'kindModels'>

/** Which provider and model each model step of a factory will use, and why. */
export function StepModelTable({ factory, labelledBy }: { factory: FactoryModels; labelledBy: string }) {
  const providers = useCatalog((s) => s.providers)
  const settings = useCatalog((s) => s.settings)
  const rows = useMemo(
    () =>
      stepModelPlan({
        factory,
        appKindModels: settings.data?.kindModels,
        defaultProviderId: settings.data?.defaultProviderId,
        providers: providers.data
      }),
    [factory, settings.data, providers.data]
  )

  if ((providers.state === 'loading' || providers.state === 'idle') && providers.data.length === 0) return <SkeletonBlock rows={3} label="Loading providers" />
  if (providers.state === 'error' && providers.data.length === 0)
    return <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
  if (rows.length === 0) return <p className="faint">No model steps yet. Add a step to see which model it will use.</p>

  return (
    <table className="step-models" aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">Step</th>
          <th scope="col">Uses</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.parent ?? ''}/${row.id}`}>
            <th scope="row" className="step-models__step">
              <span className="truncate">{row.parent ? `${row.parent} › ` : ''}{row.title}</span>
              <span className="faint step-models__kind">{KIND_META[row.kind].label}</span>
            </th>
            <td className="mono step-models__uses">{row.label}</td>
            <td className="step-models__why">
              <span className="muted">{row.reason}</span>
              {row.problem ? (
                <span className="step-models__problem" role="note"><Icon name="alert" size={12} /> {row.problem}</span>
              ) : null}
              {row.notes.map((note) => (
                <span key={note} className="step-models__note faint" role="note">{note}</span>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
