import { useEffect, useRef, useState } from 'react'
import { isProviderAdded, isCommandProvider } from '@shared/domain-helpers'
import type { EditStepsRequest, StepEditTarget } from '@shared/api'
import type { Factory, Step } from '@shared/domain'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { CodeBlock } from '@/components/CodeBlock'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Segmented, Select } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import type { ProviderChoice } from '@/components/ProviderModelPicker'
import { SectionHeading } from '@/components/SectionHeading'
import type { StepEdit } from '@/lib/factoryFlow'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { KIND_META } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { AiBusy, AiFromLine, AiModelLine, ProposalList } from './AiDraftParts'

interface Props {
  open: boolean
  factory: Factory
  /** Where it was opened from: a step's own menu aims at that step; the Steps tab's button at the end of the flow. */
  target?: StepEditTarget
  onClose(): void
  /** The user accepted. Nothing outside this edit is touched. */
  onApply(edit: StepEdit): void
  /** "Redraft the whole flow…": hands over to the dialog that drafts every step. */
  onRedraft(): void
}

type Mode = StepEditTarget['kind']

const MAX_PROMPT_IN_REQUEST = 100_000

/**
 * Adds a step to a flow that already exists, or rewrites one, from a short wish. The model is shown the current steps (and, if
 * allowed, the task as background) so there is nothing to retype; it answers with one to three steps or one replacement, and
 * the user accepts or discards. Nothing is saved or changed before that.
 */
export function EditStepsDialog({ open, factory, target, onClose, onApply, onRedraft }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const steps = factory.steps
  const [mode, setMode] = useState<Mode>('insert')
  /** Insert: the step to add after (`-1`: at the start). Change: the step to rewrite. */
  const [place, setPlace] = useState(0)
  const [wish, setWish] = useState('')
  const [useTask, setUseTask] = useState(true)
  const [choice, setChoice] = useState<ProviderChoice>({})
  const [changing, setChanging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [proposal, setProposal] = useState<Step[] | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [asked, setAsked] = useState<EditStepsRequest['target']>()
  const requestId = useRef(0)
  const wishRef = useRef<HTMLTextAreaElement>(null)

  const hasTask = !!factory.task?.trim()
  const providerId = choice.providerId ?? factory.providerId ?? settings?.defaultProviderId
  const provider = providers.find((p) => p.id === providerId)
  const model = choice.model ?? (choice.providerId ? undefined : factory.model) ?? provider?.defaultModel
  const needsModel = !!provider && !isCommandProvider(provider) && !model
  const usable = providers.filter((p) => p.enabled && isProviderAdded(p))
  const tooBig = steps.some((s) => s.prompt.length > MAX_PROMPT_IN_REQUEST) || steps.length > 60

  useEffect(() => {
    if (!open) {
      requestId.current++
      return
    }
    const from = target ?? { kind: 'insert' as const, after: steps.length - 1 }
    setMode(from.kind)
    setPlace(from.kind === 'insert' ? (from.after ?? -1) : from.index)
    setWish('')
    setProposal(null)
    setError(undefined)
    setBusy(false)
    setChanging(false)
    setUseTask(true)
    // Only opening resets the dialog; the controls change it afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const current = (): EditStepsRequest['target'] => (mode === 'insert' ? { kind: 'insert', after: place < 0 ? null : place } : { kind: 'change', index: Math.max(0, Math.min(place, steps.length - 1)) })

  const run = async (): Promise<void> => {
    if (wish.trim() === '' || needsModel || (mode === 'change' && steps.length === 0)) return
    const mine = ++requestId.current
    const where = current()
    setBusy(true)
    setError(undefined)
    setProposal(null)
    const request: EditStepsRequest = {
      instruction: wish.trim(),
      steps: steps.map((s) => ({ id: s.id, title: s.title, kind: s.kind, prompt: s.prompt })),
      target: where,
      ...(useTask && hasTask ? { task: factory.task } : {}),
      providerId: choice.providerId ?? factory.providerId,
      model: choice.model ?? (choice.providerId ? undefined : factory.model),
      projectPath: factory.context.projectPath
    }
    try {
      const next = await api.planner.editSteps(request)
      if (mine !== requestId.current) return
      const saved = settings?.savedPresets
      const tiered = applyPresetTiers(next.steps, presetKindTiers(factory.modelPreset, saved), presetName(factory.modelPreset, saved), { onlyUntiered: true })
      setAsked(where)
      setProposal(tiered)
      setPicked(new Set(tiered.map((s) => s.id)))
    } catch (e) {
      if (mine === requestId.current) setError(errorMessage(e))
    } finally {
      if (mine === requestId.current) setBusy(false)
    }
  }

  const accept = (): void => {
    if (!proposal || !asked) return
    if (asked.kind === 'insert') {
      const chosen = proposal.filter((s) => picked.has(s.id))
      if (chosen.length === 0) return
      onApply({ kind: 'insert', after: asked.after, steps: chosen })
    } else {
      const [replacement] = proposal
      if (!replacement) return
      onApply({ kind: 'change', index: asked.index, step: replacement })
    }
    onClose()
  }

  const stepLabel = (s: Step, i: number): string => `${i + 1}. ${s.title || KIND_META[s.kind].label}`
  const old = asked?.kind === 'change' ? steps[asked.index] : undefined

  const modelLine = (
    <AiModelLine
      verb="Written by"
      providerName={provider?.name}
      model={model}
      needsModel={needsModel}
      needsModelHint="Pick one to write the step."
      choice={choice}
      onChoice={setChoice}
      fallbackProviderId={factory.providerId}
      changing={changing}
      onChangingChange={setChanging}
    />
  )

  const ready = wish.trim() !== '' && !needsModel && usable.length > 0 && !tooBig && !(mode === 'change' && steps.length === 0)
  const footer = proposal ? (
    <>
      <Button variant="danger" onClick={onClose}>Discard</Button>
      <span className="spacer" />
      <Button icon="refresh" onClick={() => void run()}>Try again</Button>
      <Button variant="primary" disabled={asked?.kind === 'insert' && picked.size === 0} onClick={accept}>
        {asked?.kind === 'change' ? 'Use this step' : `Add ${pluralize(picked.size, 'step')}`}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon="sparkles" disabled={!ready || busy} onClick={() => void run()} shortcut="mod+enter">
        Write
      </Button>
    </>
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === 'change' ? 'Change a step with AI' : 'Add a step with AI'}
      description={proposal ? 'Nothing changes until you accept.' : 'The model sees your current steps. Only what you ask for is added or changed.'}
      size="lg"
      initialFocus={wishRef}
      footer={footer}
    >
      {busy ? (
        <AiBusy>Writing the {mode === 'change' ? 'step' : 'steps'}…</AiBusy>
      ) : error ? (
        <div className="stack">
          <ErrorState compact title="Could not write the step" message={error} onRetry={() => void run()} />
          {modelLine}
        </div>
      ) : proposal ? (
        <div className="stack">
          <AiFromLine label="You asked" text={wish} onEdit={() => setProposal(null)} />
          {asked?.kind === 'change' && old ? (
            proposal[0] ? (
              <div className="edit-diff">
                <section aria-label="Before">
                  <SectionHeading as="h3" size="sub">Now</SectionHeading>
                  <p><strong>{old.title}</strong></p>
                  <CodeBlock maxHeight="md" empty="No prompt">{old.prompt}</CodeBlock>
                </section>
                <section aria-label="After">
                  <SectionHeading as="h3" size="sub">Proposed</SectionHeading>
                  <p><strong>{proposal[0].title}</strong></p>
                  <CodeBlock maxHeight="md" empty="No prompt">{proposal[0].prompt}</CodeBlock>
                </section>
              </div>
            ) : (
              <EmptyState compact icon="list" title="No step proposed" description="The model did not suggest a replacement. Try again, or say more about what should change." />
            )
          ) : (
            <ProposalList
              steps={proposal}
              picked={picked}
              onToggle={(id) => setPicked((now) => { const next = new Set(now); if (next.has(id)) next.delete(id); else next.add(id); return next })}
              label="Proposed steps"
              facts={(s) => (s.gate !== 'none' ? [s.gate === 'before' ? 'Pauses before' : 'Pauses after'] : [])}
            />
          )}
        </div>
      ) : (
        <div className="stack">
          <Segmented<Mode>
            label="What to do"
            value={mode}
            options={[
              { value: 'insert', label: 'Add a step' },
              { value: 'change', label: 'Change a step' }
            ]}
            onChange={(next) => {
              setMode(next)
              setPlace(next === 'insert' ? steps.length - 1 : Math.min(place < 0 ? 0 : place, Math.max(0, steps.length - 1)))
            }}
          />
          <Field label={mode === 'insert' ? 'Where' : 'Which step'}>
            {(id) => (
              <Select id={id} value={String(place)} onChange={(e) => setPlace(Number(e.target.value))}>
                {mode === 'insert' ? <option value="-1">At the start</option> : null}
                {steps.map((s, i) => (
                  <option key={s.id} value={i}>{mode === 'insert' ? `After step ${stepLabel(s, i)}${i === steps.length - 1 ? ' (the end)' : ''}` : stepLabel(s, i)}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={mode === 'change' ? 'What should change?' : 'What’s missing?'}>
            {(id) => (
              <textarea
                id={id}
                ref={wishRef}
                className="input"
                rows={4}
                value={wish}
                placeholder={mode === 'change' ? 'e.g. Also check for accessibility problems, and keep the output short' : 'e.g. A security review of the changed files before the tests'}
                onChange={(e) => setWish(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
                    e.preventDefault()
                    void run()
                  }
                }}
              />
            )}
          </Field>
          {hasTask ? <Checkbox checked={useTask} onChange={setUseTask} label="Use the factory’s task as background (it is not shown here)" /> : null}
          {tooBig ? <p className="field__error" role="alert">This flow is too large to send for an edit (over 60 steps or a very long prompt).</p> : null}
          {modelLine}
          <p className="field__hint">
            <Button variant="link" onClick={onRedraft}>Redraft the whole flow instead…</Button>
          </p>
        </div>
      )}
    </Modal>
  )
}
