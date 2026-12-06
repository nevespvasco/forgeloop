import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Step } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { flattenSteps, isContainer } from '@/lib/steps'
import { BASE_VARIABLES } from '@/lib/templateLint'
import type { LintIssues, StepIssues } from './stepIssues'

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
function variableItems(rootSteps: readonly Step[], step: Step, field: Field, inLoop: boolean, onInsert: (token: string) => void): MenuItem[] {
  const flat = flattenSteps(rootSteps)
  const index = flat.findIndex((f) => f.step.id === step.id)
  const current = flat[index]
  // Parallel siblings run at the same time, so their outputs are not available to each other.
  const earlier = flat.slice(0, Math.max(index, 0)).filter((f) => !isContainer(f.step) && !(current?.groupId !== undefined && f.groupId === current.groupId))
  const base: MenuItem[] = BASE_VARIABLES.filter((v) => (!v.loopOnly || inLoop) && (!v.retryOnly || field === 'prompt')).map((v) => ({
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
  const items = useMemo(() => variableItems(rootSteps, step, field, issues.ctx.inLoop, insert), [rootSteps, step, field, issues.ctx.inLoop]) // eslint-disable-line react-hooks/exhaustive-deps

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
        <Menu label="Insert variable" icon="braces" size="sm" variant="ghost" align="end" items={items} />
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${field}`}>
        {field === 'system' && !value ? <p className="prompt__intro">Optional. Instructions that frame the whole step, such as a role or house rules.</p> : intro && field === 'prompt' ? <p className="prompt__intro">{intro}</p> : null}
        <textarea
          ref={ref}
          className="input input--mono prompt__textarea"
          aria-label={field === 'prompt' ? 'Instructions' : 'System prompt'}
          rows={field === 'prompt' ? Math.min(16, Math.max(6, step.prompt.split('\n').length + 1)) : 4}
          spellCheck={false}
          value={value}
          placeholder={field === 'system' ? 'e.g. You are a careful reviewer. Prefer small changes.' : undefined}
          onChange={(e) => onChange({ ...step, [field]: e.target.value })}
        />
        <LintList issues={lint} />
      </div>
    </div>
  )
}
