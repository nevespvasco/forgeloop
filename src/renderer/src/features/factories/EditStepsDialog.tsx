import { useEffect, useRef, useState } from 'react'
import { isProviderAdded, isCommandProvider } from '@shared/domain-helpers'
import type { EditStepsRequest, StepEditTarget } from '@shared/api'
import type { Factory, Step } from '@shared/domain'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Segmented, Select, TextArea } from '@/components/Fields'
import { LogoLoader } from '@/components/LogoLoader'
import { Modal } from '@/components/Modal'
import { ProviderModelPicker, type ProviderChoice } from '@/components/ProviderModelPicker'
import type { StepEdit } from '@/lib/factoryFlow'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { navigate } from '@/lib/router'
import { KIND_META } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { Checkbox } from '@/components/Checkbox'

interface Props {
  open: boolean
  factory: Factory
  /** Where it was opened from: a step's own menu aims at that step; the Steps tab's button at the end of the flow. */
  target?: StepEditTarget
  onClose(): void
  /** The user accepted. Nothing outside this edit is touched. */
  onApply(edit: StepEdit): void
  /** "Write all the steps again…": hands over to the dialog that drafts every step. */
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
    <div className="setup-model">
      <span className="setup-model__text">
        {provider ? (
          <>
            <span className="muted">Written by</span> <strong>{provider.name}</strong>
            {model ? <span className="muted"> · {model}</span> : null}
          </>
        ) : (
          <span className="muted">No provider is ready to write it</span>
        )}
      </span>
      {usable.length === 0 ? (
        <Button size="sm" onClick={() => { onClose(); navigate({ page: 'settings', section: 'providers' }) }}>Set up a provider</Button>
      ) : needsModel ? null : (
        <button type="button" className="link-button" aria-expanded={changing} onClick={() => setChanging((c) => !c)}>{changing ? 'Done' : 'Change'}</button>
      )}
    </div>
  )
  const picker =
    changing || needsModel ? (
      <div className="stack">
        {needsModel ? <p className="muted" role="status">{provider?.name} has no model chosen yet. Pick one to write the step.</p> : null}
        <ProviderModelPicker value={choice} onChange={setChoice} inheritLabel="The factory’s provider" fallbackProviderId={factory.providerId} />
      </div>
    ) : null

  const ready = wish.trim() !== '' && !needsModel && usable.length > 0 && !tooBig && !(mode === 'change' && steps.length === 0)
  const footer = proposal ? (
    <>
      <Button onClick={onClose}>Discard</Button>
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
        <div className="setup-loading" role="status" aria-label="Writing the step">
          <LogoLoader size={64} />
          <span className="muted">Writing the {mode === 'change' ? 'step' : 'steps'}…</span>
        </div>
      ) : error ? (
        <div className="stack">
          <ErrorState compact title="Could not write the step" message={error} onRetry={() => void run()} />
          {modelLine}
          {picker}
        </div>
      ) : proposal ? (
        <div className="stack">
          <p className="setup-from"><span className="muted">You asked</span> <span className="setup-from__text truncate">{wish}</span> <button type="button" className="link-button" onClick={() => setProposal(null)}>Edit</button></p>
          {asked?.kind === 'change' && old ? (
            <div className="edit-diff">
              <section aria-label="Before">
                <h3 className="skill-review__heading">Now</h3>
                <p><strong>{old.title}</strong></p>
                <pre className="skill-review__body">{old.prompt}</pre>
              </section>
              <section aria-label="After">
                <h3 className="skill-review__heading">Proposed</h3>
                <p><strong>{proposal[0]?.title}</strong></p>
                <pre className="skill-review__body">{proposal[0]?.prompt}</pre>
              </section>
            </div>
          ) : (
            <ul className="skill-list" aria-label="Proposed steps">
              {proposal.map((s) => (
                <li key={s.id} className="skill-row">
                  <label className="skill-row__main">
                    <Checkbox checked={picked.has(s.id)} onChange={() => setPicked((now) => { const next = new Set(now); if (next.has(s.id)) next.delete(s.id); else next.add(s.id); return next })} />
                    <span className="skill-row__text">
                      <span className="skill-row__name">{s.title}</span>
                      <span className="skill-row__desc">
                        <Badge>{KIND_META[s.kind].label}</Badge> {s.tier ? <Badge>{tierOptionLabel(s.tier)}</Badge> : null}
                        {s.gate !== 'none' ? <Badge>{s.gate === 'before' ? 'Stops before it runs' : 'Stops after the answer'}</Badge> : null}
                      </span>
                      {s.tierReason ? <span className="skill-row__desc">{s.tierReason}</span> : null}
                      <details><summary className="muted">Show instructions</summary><pre className="skill-review__body">{s.prompt}</pre></details>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="stack">
          {/* Opened from a step's own menu, what to do is already said. */}
          {target ? null : (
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
          )}
          <div className="field">
            <label className="field__label" htmlFor="edit-place">{mode === 'insert' ? 'Where' : 'Which step'}</label>
            <Select id="edit-place" value={String(place)} onChange={(e) => setPlace(Number(e.target.value))}>
              {mode === 'insert' ? <option value="-1">At the start</option> : null}
              {steps.map((s, i) => (
                <option key={s.id} value={i}>{mode === 'insert' ? `After step ${stepLabel(s, i)}${i === steps.length - 1 ? ' (the end)' : ''}` : stepLabel(s, i)}</option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="edit-wish">{mode === 'change' ? 'What should change?' : 'What should it do?'}</label>
            <TextArea
              id="edit-wish"
              ref={wishRef}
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
          </div>
          {hasTask ? (
            <label className="check">
              <Checkbox checked={useTask} onChange={(on) => setUseTask(on)} /> Use the factory’s task as background (it is not shown here)
            </label>
          ) : null}
          {tooBig ? <p className="field__error" role="alert">This flow is too large to send for an edit (over 60 steps or very long instructions).</p> : null}
          {modelLine}
          {picker}
          {target ? null : (
            <p className="field__hint">
              <button type="button" className="link-button" onClick={onRedraft}>Write all the steps again…</button>
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
