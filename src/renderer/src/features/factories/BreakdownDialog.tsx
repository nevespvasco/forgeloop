import { useRef, useState } from 'react'
import type { Factory, Step } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { ProviderModelPicker, type ProviderChoice } from '@/components/ProviderModelPicker'
import { errorMessage } from '@/lib/errors'
import { excerpt, pluralize } from '@/lib/format'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { confirm } from '@/state/confirm'

interface Props {
  open: boolean
  factory: Factory
  onClose(): void
  onApply(steps: Step[], mode: 'append' | 'replace'): void
}

/** Asks a model to propose steps for a goal, lets the user pick, then merges them in. */
export function BreakdownDialog({ open, factory, onClose, onApply }: Props) {
  const [goal, setGoal] = useState('')
  const [choice, setChoice] = useState<ProviderChoice>({})
  const [proposed, setProposed] = useState<Step[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const goalRef = useRef<HTMLTextAreaElement>(null)

  const propose = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const steps = await api.planner.breakdown({
        goal: goal.trim(),
        providerId: choice.providerId ?? factory.providerId,
        model: choice.model ?? (choice.providerId ? undefined : factory.model),
        projectPath: factory.context.projectPath
      })
      setProposed(steps)
      setSelected(new Set(steps.map((s) => s.id)))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const apply = async (mode: 'append' | 'replace'): Promise<void> => {
    const chosen = (proposed ?? []).filter((s) => selected.has(s.id))
    if (mode === 'replace' && factory.steps.length > 0) {
      const ok = await confirm({
        title: 'Replace existing steps?',
        message: `This removes the ${pluralize(factory.steps.length, 'current step')} and uses the ${pluralize(chosen.length, 'selected step')} instead.`,
        confirmLabel: 'Replace steps',
        danger: true
      })
      if (!ok) return
    }
    onApply(chosen, mode)
    reset()
    onClose()
  }

  const reset = (): void => {
    setProposed(null)
    setError(undefined)
  }

  const toggle = (id: string): void =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const footer = proposed ? (
    <>
      <Button onClick={reset}>Back</Button>
      <Button disabled={selected.size === 0} onClick={() => void apply('replace')}>Replace existing steps</Button>
      <Button variant="primary" disabled={selected.size === 0} onClick={() => void apply('append')}>
        Add selected steps ({selected.size})
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon="sparkles" loading={busy} disabled={goal.trim() === ''} onClick={() => void propose()} shortcut="mod+enter">
        Break down
      </Button>
    </>
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Break down a goal with AI"
      description="Describe what you want done. The model proposes a sequence of steps you can review before adding."
      size="lg"
      initialFocus={goalRef}
      footer={footer}
    >
      {proposed ? (
        <div className="stack">
          {proposed.length === 0 ? <p className="muted">The model did not propose any steps. Try rephrasing the goal.</p> : null}
          <ul className="proposal-list">
            {proposed.map((step) => (
              <li key={step.id} className="proposal">
                <label className="proposal__label">
                  <input type="checkbox" checked={selected.has(step.id)} onChange={() => toggle(step.id)} />
                  <span className="proposal__main">
                    <span className="row">
                      <strong>{step.title}</strong>
                      <Badge tone={step.kind === 'loop' ? 'info' : 'neutral'}>{KIND_META[step.kind].label}</Badge>
                      {step.tier ? <Badge tone="info" title="Suggested difficulty: picks the model through the tier mapping">{tierOptionLabel(step.tier)}</Badge> : null}
                      {step.steps ? <span className="faint">{pluralize(step.steps.length, 'inner step')}</span> : null}
                    </span>
                    {step.tierReason ? <span className="muted">{step.tierReason}</span> : null}
                    <span className="proposal__prompt mono">{excerpt(step.prompt || step.steps?.map((s) => s.title).join(' → ') || '', 220)}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="stack">
          <Field label="Goal" error={error}>
            {(id) => (
              <textarea
                id={id}
                ref={goalRef}
                className="input"
                rows={5}
                placeholder="e.g. Add rate limiting to the public API, with tests and docs"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && goal.trim() && !busy) {
                    e.preventDefault()
                    void propose()
                  }
                }}
              />
            )}
          </Field>
          <ProviderModelPicker value={choice} onChange={setChoice} inheritLabel="Factory default" fallbackProviderId={factory.providerId} />
        </div>
      )}
    </Modal>
  )
}
