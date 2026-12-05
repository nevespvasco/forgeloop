import { useEffect, useRef, useState } from 'react'
import type { ProposeSetupRequest, SetupProposal } from '@shared/api'
import type { Factory, ModelStrategy, Step } from '@shared/domain'
import { MAX_SKILLS_PER_STEP } from '@shared/skills-helpers'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Modal } from '@/components/Modal'
import { ProviderModelPicker, type ProviderChoice } from '@/components/ProviderModelPicker'
import { Spinner } from '@/components/Spinner'
import { errorMessage } from '@/lib/errors'
import { excerpt, pluralize } from '@/lib/format'
import type { SetupChange } from '@/lib/factoryFlow'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META, createStep } from '@/lib/steps'
import { confirm } from '@/state/confirm'

interface Props {
  open: boolean
  factory: Factory
  onClose(): void
  /** Applies the chosen parts. Nothing outside what the user ticked is touched. */
  onApply(change: SetupChange): void
}

export type { SetupChange }

/** A factory that still has only the one step every new factory starts with: replacing it loses nothing the user wrote. */
function isUntouchedStarter(steps: readonly Step[]): boolean {
  const starter = createStep('custom')
  const only = steps[0]
  return steps.length === 1 && !!only && only.kind === 'custom' && only.title === starter.title && only.prompt === starter.prompt
}

const STRATEGY_LABEL: Record<ModelStrategy, string> = {
  single: 'One model for every step',
  'by-kind': 'A model per kind of step (plan, write, review, test)'
}

/**
 * Asks a model for a setup that suits the task (name, model strategy, steps, skills), then lets the user tick what to
 * take. It runs as soon as it opens, because the task is already written. Nothing is applied without a choice.
 */
export function ProposeSetupDialog({ open, factory, onClose, onApply }: Props) {
  const [choice, setChoice] = useState<ProviderChoice>({})
  const [proposal, setProposal] = useState<SetupProposal | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [useName, setUseName] = useState(false)
  const [useDescription, setUseDescription] = useState(false)
  const [useStrategy, setUseStrategy] = useState(false)
  const [stepIds, setStepIds] = useState<ReadonlySet<string>>(new Set())
  const [skills, setSkills] = useState<ReadonlySet<string>>(new Set())
  const [mode, setMode] = useState<'append' | 'replace'>('append')
  const requestId = useRef(0)

  const nameIsOpen = factory.name.trim() === '' || factory.name === 'Untitled factory'
  const descriptionIsOpen = factory.description.trim() === ''

  const run = async (): Promise<void> => {
    const mine = ++requestId.current
    setBusy(true)
    setError(undefined)
    setProposal(null)
    const request: ProposeSetupRequest = {
      task: factory.task ?? '',
      providerId: choice.providerId ?? factory.providerId,
      model: choice.model ?? (choice.providerId ? undefined : factory.model),
      projectPath: factory.context.projectPath
    }
    try {
      const next = await api.planner.proposeSetup(request)
      // A newer request (Try again, or the dialog closed and reopened) owns the screen.
      if (mine !== requestId.current) return
      setProposal(next)
      setUseName(nameIsOpen && !!next.name)
      setUseDescription(descriptionIsOpen && !!next.description)
      // The strategy is only worth changing when the factory has not chosen one.
      setUseStrategy(factory.modelStrategy === undefined)
      setStepIds(new Set(next.steps.map((s) => s.id)))
      setSkills(new Set(next.skills.filter((n) => !(factory.skills ?? []).includes(n))))
      setMode(isUntouchedStarter(factory.steps) ? 'replace' : 'append')
    } catch (e) {
      if (mine === requestId.current) setError(errorMessage(e))
    } finally {
      if (mine === requestId.current) setBusy(false)
    }
  }

  // Opens straight into the request: the task is already written.
  useEffect(() => {
    if (open) void run()
    else requestId.current++
    // Only the dialog opening starts a request; Try again starts the next one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = (set: ReadonlySet<string>, id: string, write: (next: ReadonlySet<string>) => void): void => {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    write(next)
  }

  const chosenSteps = (proposal?.steps ?? []).filter((s) => stepIds.has(s.id))
  const chosenSkills = [...skills]
  const nothing = !useName && !useDescription && !useStrategy && chosenSteps.length === 0 && chosenSkills.length === 0

  const apply = async (): Promise<void> => {
    if (!proposal) return
    if (chosenSteps.length > 0 && mode === 'replace' && !isUntouchedStarter(factory.steps) && factory.steps.length > 0) {
      const ok = await confirm({
        title: 'Replace existing steps?',
        message: `This removes the ${pluralize(factory.steps.length, 'current step')} and uses the ${pluralize(chosenSteps.length, 'selected step')} instead.`,
        confirmLabel: 'Replace steps',
        danger: true
      })
      if (!ok) return
    }
    const merged = [...new Set([...(factory.skills ?? []), ...chosenSkills])].slice(0, MAX_SKILLS_PER_STEP)
    onApply({
      ...(useName && proposal.name ? { name: proposal.name } : {}),
      ...(useDescription && proposal.description ? { description: proposal.description } : {}),
      ...(useStrategy ? { modelStrategy: proposal.modelStrategy } : {}),
      ...(chosenSteps.length > 0 ? { steps: { steps: chosenSteps, mode } } : {}),
      ...(chosenSkills.length > 0 ? { skills: merged } : {})
    })
    onClose()
  }

  const footer = proposal ? (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button icon="refresh" onClick={() => void run()}>Try again</Button>
      <Button variant="primary" disabled={nothing} onClick={() => void apply()}>Apply what I ticked</Button>
    </>
  ) : (
    <Button onClick={onClose}>Cancel</Button>
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Propose a setup from the task"
      description="A model suggests a name, how to pick models, the steps and skills. Tick what you want; nothing changes until you apply."
      size="lg"
      footer={footer}
    >
      {busy ? (
        <p className="muted row" role="status"><Spinner size={14} /> Reading the task and setting it up…</p>
      ) : error ? (
        <div className="stack">
          <ErrorState compact title="Could not propose a setup" message={error} onRetry={() => void run()} />
          <ProviderModelPicker value={choice} onChange={setChoice} inheritLabel="Factory default" fallbackProviderId={factory.providerId} />
        </div>
      ) : proposal ? (
        <div className="stack">
          {proposal.name || proposal.description ? (
            <section aria-label="Name and description" className="stack">
              {proposal.name ? (
                <label className="proposal__label">
                  <input type="checkbox" checked={useName} onChange={(e) => setUseName(e.target.checked)} />
                  <span className="proposal__main"><strong>Name: {proposal.name}</strong>{nameIsOpen ? null : <span className="muted">This factory already has a name; ticking replaces it.</span>}</span>
                </label>
              ) : null}
              {proposal.description ? (
                <label className="proposal__label">
                  <input type="checkbox" checked={useDescription} onChange={(e) => setUseDescription(e.target.checked)} />
                  <span className="proposal__main"><span>Description: {proposal.description}</span>{descriptionIsOpen ? null : <span className="muted">This factory already has a description; ticking replaces it.</span>}</span>
                </label>
              ) : null}
            </section>
          ) : null}

          <section aria-label="Model strategy">
            <label className="proposal__label">
              <input type="checkbox" checked={useStrategy} onChange={(e) => setUseStrategy(e.target.checked)} />
              <span className="proposal__main">
                <strong>Model strategy: {STRATEGY_LABEL[proposal.modelStrategy]}</strong>
                {factory.modelStrategy !== undefined && factory.modelStrategy !== proposal.modelStrategy ? <span className="muted">This factory uses “{STRATEGY_LABEL[factory.modelStrategy]}”; ticking changes it.</span> : null}
              </span>
            </label>
          </section>

          <section aria-label="Steps" className="stack">
            <div className="row">
              <strong>{pluralize(proposal.steps.length, 'step')}</strong>
              <span className="spacer" />
              <label className="row"><input type="radio" name="setup-mode" checked={mode === 'append'} onChange={() => setMode('append')} /> Add to the current steps</label>
              <label className="row"><input type="radio" name="setup-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} /> Replace them</label>
            </div>
            <ul className="proposal-list">
              {proposal.steps.map((step) => (
                <li key={step.id} className="proposal">
                  <label className="proposal__label">
                    <input type="checkbox" checked={stepIds.has(step.id)} onChange={() => toggle(stepIds, step.id, setStepIds)} />
                    <span className="proposal__main">
                      <span className="row">
                        <strong>{step.title}</strong>
                        <Badge tone="neutral">{KIND_META[step.kind].label}</Badge>
                        {step.tier ? <Badge tone="info" title="Suggested difficulty: picks the model through the tier mapping">{tierOptionLabel(step.tier)}</Badge> : null}
                      </span>
                      {step.tierReason ? <span className="muted">{step.tierReason}</span> : null}
                      <span className="proposal__prompt mono">{excerpt(step.prompt || step.steps?.map((s) => s.title).join(' → ') || '', 220)}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          {proposal.skills.length > 0 ? (
            <section aria-label="Skills" className="stack">
              <strong>Skills that fit</strong>
              <p className="muted">Only skills you already have. They stay as untrusted as before: nothing is trusted or run by adding one here.</p>
              {proposal.skills.map((name) => (
                <label key={name} className="proposal__label">
                  <input type="checkbox" checked={skills.has(name)} onChange={() => toggle(skills, name, setSkills)} disabled={(factory.skills ?? []).includes(name)} />
                  <span className="proposal__main"><strong>{name}</strong>{(factory.skills ?? []).includes(name) ? <span className="muted">Already on this factory.</span> : null}</span>
                </label>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}
