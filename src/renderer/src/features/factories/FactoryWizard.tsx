import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { describeMissingFolder, stepsUsingFolder } from '@/lib/projectFolder'
import { BasicsFields, ProjectFolderField, StepsSectionBody, TaskFields } from './FactorySections'
import { FactorySettings } from './FactorySettings'
import { FactorySkills } from './FactorySkills'
import { WorkspaceSection } from './WorkspaceSection'
import type { FactoryDraft } from './useFactoryDraft'

type WizardStep = 'basics' | 'task' | 'steps' | 'skills' | 'safety'

const STEPS: readonly { id: WizardStep; title: string; description: string }[] = [
  { id: 'basics', title: 'Basics', description: 'Name it, say what it is for, choose the project folder and where a run works.' },
  { id: 'task', title: 'Task', description: 'What the task box asks for, and which model answers by default.' },
  { id: 'steps', title: 'Steps', description: 'What happens, in order. You can change all of this later on the Setup page.' },
  { id: 'skills', title: 'Skills', description: 'Instructions the model can follow in every step.' },
  { id: 'safety', title: 'Safety and budget', description: 'Spending limits and what commands may do without asking.' }
]

interface Props {
  open: boolean
  draft: FactoryDraft
  /** Closes the wizard, finished or not. The factory is already saved: nothing here can be lost. */
  onClose(): void
}

/**
 * The first look at a new factory: the same parts as the Setup page, one at a time, in the order they are set up.
 * It edits the factory itself (autosaved like everywhere else), so "Finish" at any point leaves a working factory.
 */
export function FactoryWizard({ open, draft, onClose }: Props) {
  const [index, setIndex] = useState(0)
  const nextRef = useRef<HTMLButtonElement>(null)
  const { factory } = draft
  const uses = useMemo(() => (factory ? stepsUsingFolder(factory.steps) : []), [factory])
  if (!factory) return null
  const step = STEPS[index] ?? STEPS[0]!
  const last = index === STEPS.length - 1
  const projectPath = factory.context.projectPath

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Set up your factory"
      description={step.description}
      size="xl"
      initialFocus={nextRef}
      footer={
        <>
          {index > 0 ? <Button variant="ghost" onClick={() => setIndex(index - 1)}>Back</Button> : null}
          <span className="spacer" />
          {last ? null : <Button onClick={onClose}>Finish now</Button>}
          <Button ref={nextRef} variant="primary" onClick={() => (last ? onClose() : setIndex(index + 1))}>{last ? 'Finish' : 'Next'}</Button>
        </>
      }
    >
      <div className="wizard">
        <ol className="wizard__steps" aria-label="Setup steps">
          {STEPS.map((s, i) => (
            <li key={s.id} className={`wizard__step${i === index ? ' is-current' : ''}${i < index ? ' is-done' : ''}`}>
              <button type="button" className="wizard__step-button" aria-current={i === index ? 'step' : undefined} onClick={() => setIndex(i)}>
                <span className="wizard__num" aria-hidden="true">{i < index ? <Icon name="check" size={12} /> : i + 1}</span>
                <span>{s.title}</span>
              </button>
            </li>
          ))}
        </ol>

        <div className="wizard__panel stack" aria-live="polite">
          {step.id === 'basics' ? (
            <>
              <BasicsFields draft={draft} />
              <div className="field">
                <span className="field__label">Project folder</span>
                <ProjectFolderField draft={draft} manage={false} />
                {!projectPath && uses.length > 0 ? (
                  <div className="callout callout--info">
                    <Icon name="info" size={16} />
                    <div className="callout__body">
                      {uses.length === 1 ? 'One step uses' : `${uses.length} steps use`} the project: {uses.map((use) => use.title).join(', ')}. {describeMissingFolder(uses)}
                    </div>
                  </div>
                ) : null}
              </div>
              <WorkspaceSection draft={draft} />
            </>
          ) : null}
          {step.id === 'task' ? <TaskFields draft={draft} /> : null}
          {step.id === 'steps' ? <StepsSectionBody draft={draft} /> : null}
          {step.id === 'skills' ? <FactorySkills draft={draft} /> : null}
          {step.id === 'safety' ? <FactorySettings draft={draft} /> : null}
        </div>
      </div>
    </Modal>
  )
}
