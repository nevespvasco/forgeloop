import { useEffect, useRef, useState } from 'react'
import type { Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

interface Props {
  run: Run
  step: StepRun | null
  onClose(): void
}

/** Small dialog to keep a step's output as a memory entry. */
export function SaveMemoryDialog({ run, step, onClose }: Props) {
  const [title, setTitle] = useState('')
  const [scope, setScope] = useState(run.factoryId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!step) return
    setTitle(`${run.factoryName}: ${step.title}`)
    setScope(run.factoryId)
    setText(step.output)
    setError(undefined)
  }, [step, run.factoryId, run.factoryName])

  const save = async (): Promise<void> => {
    if (!step) return
    setBusy(true)
    try {
      await api.memory.save({ scope, title: title.trim(), text, pinned: false, source: { runId: run.id, path: step.path } })
      toast.success('Saved to memory', title.trim() || step.title)
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={step !== null}
      onClose={onClose}
      title="Save to memory"
      description="Memory is read only by steps whose prompt asks for it (with {{memory}}), and only within the memory budget."
      initialFocus={titleRef}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={text.trim() === ''} onClick={() => void save()}>Save</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Title">
          {(id) => (
            <input
              id={id}
              ref={titleRef}
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && title.trim() && text.trim()) void save()
              }}
            />
          )}
        </Field>
        <Field label="Scope">
          {(id) => (
            <Select id={id} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value={run.factoryId}>This factory ({run.factoryName})</option>
              <option value="global">Global (all factories)</option>
            </Select>
          )}
        </Field>
        <Field label="Content" error={error}>
          {(id) => <textarea id={id} className="input input--mono" rows={8} value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  )
}
