import { useRef, useState } from 'react'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { errorMessage } from '@/lib/errors'
import { applySetupChange, type SetupChange } from '@/lib/factoryFlow'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { blankFactory, openFactory } from './newFactory'
import { ProposeSetupDialog } from './ProposeSetupDialog'

/**
 * "Start from a task": write the task, a model proposes the whole setup, the user reviews it and
 * may change anything or nothing. The factory is created only when the review is accepted; cancelling creates nothing.
 */
export function TaskFirstDialog() {
  const open = useUi((s) => s.taskFirstOpen)
  const setOpen = useUi((s) => s.setTaskFirstOpen)
  // The project was chosen in the first step of "New factory" (ADR-0046).
  const projectId = useUi((s) => s.newFactoryProjectId)
  const [task, setTask] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [base, setBase] = useState<Factory>()
  const taskRef = useRef<HTMLTextAreaElement>(null)

  const close = (): void => {
    setOpen(false)
    setReviewing(false)
    setBase(undefined)
    setTask('')
  }

  const propose = (): void => {
    const defaults = useCatalog.getState().settings.data?.factoryDefaults
    // The folder, files and workspace come from the project, so those defaults are left out.
    const forDefaults = defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined
    setBase({ ...applyFactoryDefaults(blankFactory(useUi.getState().newFactoryIdentity), forDefaults), task: task.trim(), projectId })
    setReviewing(true)
  }

  const create = async (change: SetupChange): Promise<void> => {
    if (!base) return
    try {
      const saved = await api.factories.save(applySetupChange(base, change))
      toast.success('Factory created', saved.name)
      close()
      openFactory(saved, 'task')
    } catch (error) {
      toast.error('Could not create the factory', errorMessage(error))
    }
  }

  return (
    <>
      <Modal
        open={open && !reviewing}
        onClose={close}
        title="Start from a task"
        description="Describe what you want done. A model proposes the whole setup, and you review it before anything is created."
        size="md"
        initialFocus={taskRef}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" icon="sparkles" disabled={task.trim() === ''} onClick={propose} shortcut="mod+enter">
              Propose setup
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="Task">
            {(id) => (
              <textarea
                id={id}
                ref={taskRef}
                className="input"
                rows={6}
                value={task}
                placeholder="Describe the task…"
                onChange={(e) => setTask(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && task.trim()) {
                    e.preventDefault()
                    propose()
                  }
                }}
              />
            )}
          </Field>
        </div>
      </Modal>
      {base ? <ProposeSetupDialog open={open && reviewing} factory={base} onClose={() => setReviewing(false)} onApply={(change) => void create(change)} /> : null}
    </>
  )
}
