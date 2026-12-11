import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { PromptRefineAction } from '@shared/api'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { errorMessage } from '@/lib/errors'
import { applySuggestion } from '@/lib/promptRefine'
import { toast } from '@/state/toasts'
import type { Step } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { flattenSteps, isContainer } from '@/lib/steps'
import { BASE_VARIABLES } from '@/lib/templateLint'
import type { LintIssues, StepIssues } from './stepIssues'
import { TextArea } from '@/components/Fields'

type Field = 'prompt' | 'system'

export function LintList({ issues }: { issues: LintIssues }) {
  if (issues.length === 0) return null
  return (
    <ul className="lint" aria-label="Template warnings">
      {issues.map((issue) => (
        <li key={`${issue.start}-${issue.token}`} className="lint__item">
          <Icon name="alert" size={13} />
          <span>
            <code className="lint__token">{issue.token}</code> line {issue.line}: {issue.message}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** The variables a step may use: the base ones, then the output of every step that runs before it. */
function variableItems(rootSteps: readonly Step[], step: Step, field: Field, inLoop: boolean, inEach: boolean, onInsert: (token: string) => void): MenuItem[] {
  const flat = flattenSteps(rootSteps)
  const index = flat.findIndex((f) => f.step.id === step.id)
  const current = flat[index]
  // Parallel siblings run at the same time, so their outputs are not available to each other.
  const earlier = flat.slice(0, Math.max(index, 0)).filter((f) => !isContainer(f.step) && !(current?.groupId !== undefined && f.groupId === current.groupId))
  const base: MenuItem[] = BASE_VARIABLES.filter((v) => (!v.loopOnly || inLoop) && (!v.eachOnly || inEach) && (!v.retryOnly || field === 'prompt')).map((v) => ({
    id: v.name,
    label: `{{${v.name}}}`,
    description: v.retryOnly && step.gate !== 'after' ? `${v.description}. Needs “Pause after the answer” to be filled.` : v.description,
    onSelect: () => onInsert(`{{${v.name}}}`)
  }))
  const outputs: MenuItem[] = earlier.map(({ step: s }, i) => ({
    id: `out-${s.id}`,
    label: `${s.title} output`,
    description: `The answer of an earlier step`,
    separated: i === 0,
    onSelect: () => onInsert(`{{steps.${s.id}.output}}`)
  }))
  return [...base, ...outputs]
}

interface Props {
  step: Step
  rootSteps: readonly Step[]
  issues: StepIssues
  /** Shown above the box: what this text is for. */
  intro?: string
  onChange(step: Step): void
}

/** The main thing of a model step: its instructions, with the system prompt one tab away and variables one menu away. */
export function PromptEditor({ step, rootSteps, issues, intro, onChange }: Props) {
  const [field, setField] = useState<Field>('prompt')
  const ref = useRef<HTMLTextAreaElement>(null)
  const tabsId = useId()
  const value = step[field]
  // Selected text can be worked on by a model; what comes back is a suggestion to accept or discard, shown as plain text.
  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 })
  const [suggestion, setSuggestion] = useState<{ action: PromptRefineAction; original: string; start: number; end: number; text: string } | null>(null)
  const [refining, setRefining] = useState(false)
  const selected = value.slice(selection.start, selection.end)
  const trackSelection = (): void => {
    const el = ref.current
    if (el) setSelection({ start: el.selectionStart, end: el.selectionEnd })
  }
  const refine = async (action: PromptRefineAction): Promise<void> => {
    const { start, end } = selection
    const original = value.slice(start, end)
    if (!original.trim()) return
    setRefining(true)
    try {
      const { text } = await api.planner.refinePrompt({ text: original, action })
      setSuggestion({ action, original, start, end, text })
    } catch (error) {
      toast.error('Could not improve the text', errorMessage(error))
    } finally {
      setRefining(false)
    }
  }
  const accept = (mode: 'replace' | 'append'): void => {
    if (!suggestion) return
    const before = value
    const next = applySuggestion(value, suggestion, mode)
    onChange({ ...step, [field]: next })
    setSuggestion(null)
    toast.undoable('Text updated', 'The suggestion was added to the step.', () => onChange({ ...step, [field]: before }))
  }
  const lint = field === 'prompt' ? issues.prompt : issues.system

  const insert = (token: string): void => {
    const el = ref.current
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? start
    onChange({ ...step, [field]: value.slice(0, start) + token + value.slice(end) })
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  const items = useMemo(() => variableItems(rootSteps, step, field, issues.ctx.inLoop, issues.ctx.inEach === true, insert), [rootSteps, step, field, issues.ctx.inLoop, issues.ctx.inEach]) // eslint-disable-line react-hooks/exhaustive-deps

  const tabs: { id: Field; label: string; mark: boolean; warn: number }[] = [
    { id: 'prompt', label: 'Instructions', mark: false, warn: issues.prompt.length },
    { id: 'system', label: 'System prompt', mark: step.system.trim() !== '', warn: issues.system.length }
  ]
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = field === 'prompt' ? 'system' : 'prompt'
    setField(next)
    requestAnimationFrame(() => document.getElementById(`${tabsId}-${next}`)?.focus())
  }

  return (
    <div className="prompt">
      <div className="prompt__bar">
        <div className="prompt__tabs" role="tablist" aria-label="Text of this step" onKeyDown={onKeyDown}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              id={`${tabsId}-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={field === tab.id}
              aria-controls={`${tabsId}-panel`}
              tabIndex={field === tab.id ? 0 : -1}
              className="prompt__tab"
              onClick={() => setField(tab.id)}
            >
              {tab.label}
              {tab.mark ? <span className="prompt__dot" aria-label="has text" /> : null}
              {tab.warn > 0 ? <span className="prompt__warn" aria-label={`${tab.warn} warnings`}>{tab.warn}</span> : null}
            </button>
          ))}
        </div>
        <Menu
          label={refining ? 'Working…' : 'Improve selection'}
          icon="sparkles"
          size="sm"
          variant="ghost"
          align="end"
          items={(['tighten', 'acceptance', 'checklist', 'explain'] as const).map<MenuItem>((action) => ({
            id: action,
            label: { tighten: 'Tighten the wording', acceptance: 'Add acceptance criteria', checklist: 'Turn into a checklist', explain: 'Explain the variables' }[action],
            description: selected.trim() ? undefined : 'Select some of the text first',
            disabled: refining || !selected.trim(),
            onSelect: () => void refine(action)
          }))}
        />
        <Menu label="Insert variable" icon="braces" size="sm" variant="ghost" align="end" items={items} />
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${field}`}>
        {field === 'system' && !value ? <p className="prompt__intro">Optional. Instructions that frame the whole step, such as a role or house rules.</p> : intro && field === 'prompt' ? <p className="prompt__intro">{intro}</p> : null}
        <TextArea
          ref={ref}
          mono className="prompt__textarea"
          aria-label={field === 'prompt' ? 'Instructions' : 'System prompt'}
          rows={field === 'prompt' ? Math.min(16, Math.max(6, step.prompt.split('\n').length + 1)) : 4}
          spellCheck={false}
          value={value}
          placeholder={field === 'system' ? 'e.g. You are a careful reviewer. Prefer small changes.' : undefined}
          onChange={(e) => onChange({ ...step, [field]: e.target.value })}
          onSelect={trackSelection}
          onKeyUp={trackSelection}
          onMouseUp={trackSelection}
        />
        {suggestion ? (
          <section className="prompt__suggestion" aria-label="Suggestion from the model">
            <p className="prompt__suggestion-note faint">A suggestion. Nothing changes until you accept it.</p>
            <TextArea mono className="prompt__suggestion-text" aria-label="Suggested text" readOnly rows={Math.min(10, Math.max(3, suggestion.text.split('\n').length))} value={suggestion.text} />
            <div className="prompt__suggestion-actions">
              {suggestion.action === 'explain' ? null : suggestion.action === 'tighten' ? <Button size="sm" variant="primary" onClick={() => accept('replace')}>Replace the selection</Button> : <Button size="sm" variant="primary" onClick={() => accept('append')}>Add below the selection</Button>}
              <Button size="sm" variant="ghost" onClick={() => setSuggestion(null)}>Discard</Button>
            </div>
          </section>
        ) : null}
        <LintList issues={lint} />
      </div>
    </div>
  )
}
