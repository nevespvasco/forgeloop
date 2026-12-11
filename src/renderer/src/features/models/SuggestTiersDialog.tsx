import { useState } from 'react'
import type { Factory, Step } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Modal } from '@/components/Modal'
import { ProviderModelPicker, type ProviderChoice } from '@/components/ProviderModelPicker'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { applyTierChanges, ratableSteps, tierChanges, tierOptionLabel, type TierChange } from '@/lib/modelStrategy'
import './models.css'
import { Checkbox } from '@/components/Checkbox'

interface Props {
  open: boolean
  factory: Factory
  onClose(): void
  onApply(steps: Step[]): void
}

/**
 * Asks a model how hard each step is and shows what would change (ADR-0037). Prompts go as written, never rendered,
 * so no project files or memory leave the machine. Nothing changes until the user applies the rows they keep.
 */
export function SuggestTiersDialog({ open, factory, onClose, onApply }: Props) {
  const [choice, setChoice] = useState<ProviderChoice>({})
  const [changes, setChanges] = useState<TierChange[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const steps = ratableSteps(factory.steps)

  const reset = (): void => {
    setChanges(null)
    setError(undefined)
  }
  const close = (): void => {
    reset()
    onClose()
  }

  const rate = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const suggestions = await api.planner.suggestTiers({
        steps: steps.map((s) => ({ id: s.id, title: s.title, kind: s.kind, prompt: s.prompt })),
        ...(factory.description.trim() ? { description: factory.description.trim() } : {}),
        providerId: choice.providerId ?? factory.providerId,
        model: choice.model ?? (choice.providerId ? undefined : factory.model)
      })
      const next = tierChanges(factory.steps, suggestions)
      setChanges(next)
      setSelected(new Set(next.map((c) => c.id)))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const apply = (): void => {
    onApply(applyTierChanges(factory.steps, (changes ?? []).filter((c) => selected.has(c.id))))
    close()
  }

  const toggle = (id: string): void =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const footer = changes ? (
    <>
      <Button onClick={reset}>Back</Button>
      <Button variant="primary" disabled={selected.size === 0} onClick={apply}>Apply selected ({selected.size})</Button>
    </>
  ) : (
    <>
      <Button onClick={close}>Cancel</Button>
      <Button variant="primary" icon="sparkles" loading={busy} disabled={steps.length === 0} onClick={() => void rate()}>
        Rate {pluralize(steps.length, 'step')}
      </Button>
    </>
  )

  return (
    <Modal
      open={open}
      onClose={close}
      title="Suggest a tier for each step"
      description="A model reads each step's title and prompt, as written, and says how hard it is. You choose which suggestions to keep."
      size="lg"
      footer={footer}
    >
      {changes ? (
        changes.length === 0 ? (
          <p className="muted">Every step already has the tier the model would pick. Nothing to change.</p>
        ) : (
          <ul className="proposal-list" aria-label="Suggested tier changes">
            {changes.map((change) => (
              <li key={change.id} className="proposal">
                <label className="proposal__label">
                  <Checkbox checked={selected.has(change.id)} onChange={() => toggle(change.id)} />
                  <span className="proposal__main">
                    <span className="row">
                      <strong>{change.title}</strong>
                      <span className="faint">{change.from ? tierOptionLabel(change.from) : 'No tier'} →</span>
                      <Badge tone="info">{tierOptionLabel(change.to)}</Badge>
                    </span>
                    {change.why ? <span className="muted tier-suggestion__why">{change.why}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="stack">
          {steps.length === 0 ? <p className="muted">This factory has no model steps to rate yet.</p> : null}
          {error ? <p className="field__error" role="alert">{error}</p> : null}
          <ProviderModelPicker value={choice} onChange={setChoice} inheritLabel="Factory default" fallbackProviderId={factory.providerId} />
          <p className="faint">Tip: a strong model rates best; this is one short call.</p>
        </div>
      )}
    </Modal>
  )
}
