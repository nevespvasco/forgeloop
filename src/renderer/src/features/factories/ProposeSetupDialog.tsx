import { useEffect, useRef, useState } from 'react'
import { isProviderAdded, isCommandProvider, isFactoryNameTaken, uniqueFactoryName } from '@shared/domain-helpers'
import type { ProposeSetupRequest, SetupProposal } from '@shared/api'
import type { Factory, ModelStrategy, Step } from '@shared/domain'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { MAX_SKILLS_PER_STEP } from '@shared/skills-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { ErrorState } from '@/components/EmptyState'
import { Field, Segmented } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import type { ProviderChoice } from '@/components/ProviderModelPicker'
import { SectionHeading } from '@/components/SectionHeading'
import { Tooltip } from '@/components/Tooltip'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { nameFromTask, type SetupChange } from '@/lib/factoryFlow'
import { conditionSummary } from '@/lib/stepSummary'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import type { FactoryIdentity } from '@/state/identity'
import { AiBusy, AiFromLine, AiModelLine, ProposalList } from './AiDraftParts'

interface Props {
  open: boolean
  factory: Factory
  /** `draft` starts at once when the factory has a task (the Task tab); `brief` always asks what the steps should do first (the Steps tab). */
  start?: 'draft' | 'brief'
  onClose(): void
  /**
   * Set when the factory does not exist yet (Home, ADR-0082): the review asks for the name and description, prefilled from the
   * proposal, and `onApply` gets what the user confirmed. Names are unique per project (ADR-0047), so the project is needed.
   */
  identity?: { projectId: string }
  /** Applies the chosen parts. Nothing outside what the user ticked is touched. */
  onApply(change: SetupChange, identity?: FactoryIdentity): void
}

export type { SetupChange }

const STRATEGY_LABEL: Record<ModelStrategy, string> = {
  single: 'One model for every step',
  'by-kind': 'A model per difficulty'
}

type Phase = 'brief' | 'draft'

/** What a proposed step carries besides its prompt, so ticking it is an informed choice. */
function proposedFacts(step: Step, all: readonly Step[]): string[] {
  const facts: string[] = []
  if (step.skills?.length) facts.push(`Skills: ${step.skills.join(', ')}`)
  if (step.remember) facts.push('Remembers its output')
  if (step.when) facts.push(conditionSummary(step.when, (source) => all.find((s) => s.id === source)?.title ?? source))
  if (step.gate !== 'none') facts.push(step.gate === 'before' ? 'Pauses before' : 'Pauses after')
  return facts
}

/**
 * Asks a model for steps, a model strategy and skills that fit a brief (by default the factory's task), then lets the user tick
 * what to take. The name and description are the user's own and never proposed. Nothing is applied without a choice.
 */
export function ProposeSetupDialog({ open, factory, start = 'draft', identity, onClose, onApply }: Props) {
  const factories = useCatalog((s) => s.factories.data)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const [brief, setBrief] = useState('')
  const [phase, setPhase] = useState<Phase>('brief')
  const [choice, setChoice] = useState<ProviderChoice>({})
  const [changing, setChanging] = useState(false)
  const [proposal, setProposal] = useState<SetupProposal | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [useStrategy, setUseStrategy] = useState(false)
  const [stepIds, setStepIds] = useState<ReadonlySet<string>>(new Set())
  const [skills, setSkills] = useState<ReadonlySet<string>>(new Set())
  const [mode, setMode] = useState<'append' | 'replace'>('append')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const requestId = useRef(0)
  const briefRef = useRef<HTMLTextAreaElement>(null)

  const hasSteps = factory.steps.length > 0
  const providerId = choice.providerId ?? factory.providerId ?? settings?.defaultProviderId
  const provider = providers.find((p) => p.id === providerId)
  const model = choice.model ?? (choice.providerId ? undefined : factory.model) ?? provider?.defaultModel
  // A local or compatible provider ships with no model: asking it would only fail, so ask for one first.
  const needsModel = !!provider && !isCommandProvider(provider) && !model
  const usable = providers.filter((p) => p.enabled && isProviderAdded(p))

  const run = async (text: string): Promise<void> => {
    if (text.trim() === '' || needsModel) return
    const mine = ++requestId.current
    setPhase('draft')
    setBusy(true)
    setError(undefined)
    setProposal(null)
    const request: ProposeSetupRequest = {
      task: text.trim(),
      providerId: choice.providerId ?? factory.providerId,
      model: choice.model ?? (choice.providerId ? undefined : factory.model),
      projectPath: factory.context.projectPath
    }
    try {
      const next = await api.planner.proposeSetup(request)
      // A newer request (Try again, or the dialog closed and reopened) owns the screen.
      if (mine !== requestId.current) return
      // Every step ends up with a tier: the model's own where it gave one, the factory's preset for the rest (ADR-0051).
      const saved = settings?.savedPresets
      const steps = applyPresetTiers(next.steps, presetKindTiers(factory.modelPreset, saved), presetName(factory.modelPreset, saved), { onlyUntiered: true })
      setProposal({ ...next, steps })
      if (identity) {
        setName(uniqueFactoryName((next.name?.trim() || nameFromTask(text)).slice(0, 80), factories, identity.projectId))
        setDescription((next.description ?? '').slice(0, 300))
      }
      // The strategy is always offered ticked, so the proposed tiers are used; the user can still untick it.
      setUseStrategy(true)
      setStepIds(new Set(steps.map((s) => s.id)))
      setSkills(new Set(next.skills.filter((n) => !(factory.skills ?? []).includes(n))))
      setMode('append')
    } catch (e) {
      if (mine === requestId.current) setError(errorMessage(e))
    } finally {
      if (mine === requestId.current) setBusy(false)
    }
  }

  useEffect(() => {
    if (!open) {
      requestId.current++
      return
    }
    const text = factory.task ?? ''
    setBrief(text)
    setChanging(false)
    setProposal(null)
    setError(undefined)
    setBusy(false)
    setPhase('brief')
    // Opens straight into a draft when the task is already written and the model can be asked.
    if (start === 'draft' && text.trim() !== '') void run(text)
    // Only the dialog opening starts a request; the buttons start the next ones.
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
  const nothing = !useStrategy && chosenSteps.length === 0 && chosenSkills.length === 0
  const nameTaken = identity ? isFactoryNameTaken(name, factories, identity.projectId) : false
  const nameProblem = !identity ? undefined : name.trim() === '' ? 'Give the factory a name.' : nameTaken ? 'Another factory in this project has this name.' : undefined

  const apply = async (): Promise<void> => {
    if (!proposal) return
    if (chosenSteps.length > 0 && hasSteps && mode === 'replace') {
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
      ...(useStrategy ? { modelStrategy: proposal.modelStrategy } : {}),
      ...(chosenSteps.length > 0 ? { steps: { steps: chosenSteps, mode: hasSteps ? mode : 'append' } } : {}),
      ...(chosenSkills.length > 0 ? { skills: merged } : {})
    }, identity ? { name: name.trim(), description: description.trim() } : undefined)
    onClose()
  }

  const modelLine = (
    <AiModelLine
      verb="Drafted with"
      providerName={provider?.name}
      model={model}
      needsModel={needsModel}
      needsModelHint="Pick one to draft the setup."
      choice={choice}
      onChoice={setChoice}
      fallbackProviderId={factory.providerId}
      changing={changing}
      onChangingChange={setChanging}
    />
  )

  const footer =
    phase === 'brief' ? (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon="sparkles" disabled={brief.trim() === '' || needsModel || usable.length === 0} onClick={() => void run(brief)} shortcut="mod+enter">
          Draft
        </Button>
      </>
    ) : proposal ? (
      <>
        <Button variant="danger" onClick={onClose}>Discard</Button>
        <span className="spacer" />
        <Button icon="refresh" onClick={() => void run(brief)}>Try again</Button>
        <Button variant="primary" disabled={identity ? nameProblem !== undefined : nothing} onClick={() => void apply()}>
          {identity ? 'Create factory' : chosenSteps.length > 0 ? `Apply ${pluralize(chosenSteps.length, 'step')}` : 'Apply'}
        </Button>
      </>
    ) : (
      <Button onClick={onClose}>Cancel</Button>
    )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={identity ? 'New factory' : hasSteps ? 'Add steps with AI' : 'Set up with AI'}
      description={phase === 'draft' && proposal ? (identity ? 'Name it and tick what to keep. Nothing is created until you press Create.' : 'Tick what to keep. Nothing changes until you apply.') : 'A model drafts the steps. You choose what to keep.'}
      size="lg"
      initialFocus={briefRef}
      footer={footer}
    >
      {phase === 'brief' ? (
        <div className="stack">
          <Field label="What should the steps do?">
            {(id) => (
              <textarea
                id={id}
                ref={briefRef}
                className="input"
                rows={5}
                value={brief}
                placeholder="e.g. Add input validation to the signup form, with tests"
                onChange={(e) => setBrief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && brief.trim() && !needsModel) {
                    e.preventDefault()
                    void run(brief)
                  }
                }}
              />
            )}
          </Field>
          {modelLine}
        </div>
      ) : busy ? (
        <AiBusy from={{ label: 'Drafting from', text: brief }}>Drafting the steps…</AiBusy>
      ) : error ? (
        <div className="stack">
          <ErrorState compact title="Could not draft a setup" message={error} onRetry={() => void run(brief)} />
          {modelLine}
        </div>
      ) : proposal ? (
        <div className="stack">
          <AiFromLine label="From" text={brief} onEdit={() => setPhase('brief')} />

          {identity ? (
            <section aria-label="Name and description" className="stack">
              <Field label="Name" error={nameProblem}>
                {(id) => <input id={id} className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <Field label="Description (optional)">
                {(id) => <input id={id} className="input" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />}
              </Field>
            </section>
          ) : null}

          <Checkbox
            checked={useStrategy}
            onChange={setUseStrategy}
            label={STRATEGY_LABEL[proposal.modelStrategy]}
            description={
              factory.modelStrategy !== undefined && factory.modelStrategy !== proposal.modelStrategy
                ? `Model strategy. This factory uses “${STRATEGY_LABEL[factory.modelStrategy]}”; ticking changes it.`
                : 'Model strategy'
            }
          />

          <section aria-label="Steps" className="stack">
            <SectionHeading
              as="h3"
              size="sub"
              aside={
                hasSteps ? (
                  <Segmented<'append' | 'replace'>
                    label="What to do with the current steps"
                    size="sm"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'append', label: 'Add to current' },
                      { value: 'replace', label: 'Replace them' }
                    ]}
                  />
                ) : undefined
              }
            >
              {pluralize(proposal.steps.length, 'step')}
            </SectionHeading>
            <ProposalList steps={proposal.steps} picked={stepIds} onToggle={(id) => toggle(stepIds, id, setStepIds)} label="Proposed steps" facts={proposedFacts} />
          </section>

          {proposal.skills.length > 0 ? (
            <section aria-label="Skills" className="stack">
              <SectionHeading as="h3" size="sub">Skills that fit</SectionHeading>
              <div className="setup-skills">
                {proposal.skills.map((name) => {
                  const have = (factory.skills ?? []).includes(name)
                  const box = <Checkbox className="setup-skill" label={name} checked={have || skills.has(name)} onChange={() => toggle(skills, name, setSkills)} disabled={have} />
                  return have ? <Tooltip key={name} label="Already on this factory" side="top">{box}</Tooltip> : <span key={name}>{box}</span>
                })}
              </div>
            </section>
          ) : null}
          {modelLine}
        </div>
      ) : null}
    </Modal>
  )
}
