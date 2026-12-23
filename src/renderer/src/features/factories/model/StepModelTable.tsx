import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { tierOptionLabel, type StepModelRow } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { levelWords } from './providerNotes'
import '@/features/models/models.css'

/** Which provider and model each model step of a factory will use, and why. */
export function StepModelTable({ rows, single, labelledBy }: { rows: readonly StepModelRow[]; /** One model for every step: levels are not used, so they are not shown. */ single: boolean; labelledBy: string }) {
  const providers = useCatalog((s) => s.providers)
  const levels = useLevels()

  if ((providers.state === 'loading' || providers.state === 'idle') && providers.data.length === 0) return <SkeletonBlock rows={3} label="Loading providers" />
  if (providers.state === 'error' && providers.data.length === 0)
    return <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
  if (rows.length === 0) return <p className="muted">No step uses a model yet. Add one in the Steps tab.</p>

  return (
    <table className="step-models" aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">Step</th>
          {single ? null : <th scope="col">Level</th>}
          <th scope="col">Uses</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.parent ?? ''}/${row.id}`}>
            <th scope="row">
              <div className="step-models__step">
                <span className="truncate">{row.parent ? `${row.parent} › ` : ''}{row.title}</span>
                <span className="faint step-models__kind">{KIND_META[row.kind].label}</span>
              </div>
            </th>
            {single ? null : (
              <td>
                <div className="step-models__tier">
                  <span className={row.tier ? '' : 'muted'}>{row.tier ? tierOptionLabel(row.tier, levels) : row.kindTier ? `Automatic (${tierOptionLabel(row.kindTier, levels).toLowerCase()})` : 'Automatic'}</span>
                  {row.tierReason ? <span className="faint step-models__note">{levelWords(row.tierReason)}</span> : null}
                </div>
              </td>
            )}
            <td className="mono step-models__uses">
              {row.label}
              {row.escalation ? (
                <span className="step-models__escalation">
                  <Icon name="loop" size={12} /> From round {row.escalation.after + 1}: {row.escalation.label}
                </span>
              ) : null}
            </td>
            <td>
              <div className="step-models__why">
                <span className="muted">{levelWords(row.reason)}</span>
                {row.problem ? <span className="step-models__problem" role="note"><Icon name="alert" size={12} /> {row.problem}</span> : null}
                {row.notes.map((note) => <span key={note} className="step-models__note faint" role="note">{levelWords(note)}</span>)}
                {row.escalation ? (
                  <>
                    <span className="muted step-models__note">Later rounds: {levelWords(row.escalation.reason)}</span>
                    {row.escalation.problem ? <span className="step-models__problem" role="note"><Icon name="alert" size={12} /> {row.escalation.problem}</span> : null}
                    {row.escalation.notes.filter((n) => !row.notes.includes(n)).map((note) => <span key={`esc-${note}`} className="step-models__note faint" role="note">{levelWords(note)}</span>)}
                  </>
                ) : null}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
