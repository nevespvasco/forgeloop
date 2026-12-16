import { useEffect, useRef, useState } from 'react'
import { Badge, Button, IconButton } from '@nevespvasco/dark-ui-kit'
import { MessageSquare, X } from 'lucide-react'
import type { RunEvent } from '@shared/domain'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

const live = (row: TaskRow): boolean => row.phase === 'working'
const stopped = (row: TaskRow): boolean => row.phase === 'paused' || row.phase === 'blocked'

/** A task can be written to while it works (its next step reads the note) and while it is stopped (the note goes with the resume). */
export const canWriteTo = (row: TaskRow): boolean => live(row) || stopped(row)

export const TASK_CHAT_ID = 'ap-task-chat'

/**
 * The panel to write to a task, beside the canvas instead of above it: it only takes room while it is open, and the canvas keeps
 * the rest of the page. Escape closes it and gives the focus back to the button that opened it.
 */
export function TaskChat({ row, onClose, onChanged }: { row: TaskRow; onClose(): void; onChanged(): void }) {
  const events = useLoad<RunEvent[]>(async () => (row.runId ? api.runs.events(row.runId) : []), [row.runId, row.phase])
  const { reload } = events
  useEffect(() => {
    if (!live(row)) return
    const timer = setInterval(() => void reload(), 5000)
    return () => clearInterval(timer)
  }, [row, reload])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => box.current?.focus(), [])

  const messages = (events.data ?? []).filter((e): e is Extract<RunEvent, { type: 'run.steer' }> => e.type === 'run.steer')

  const send = async (): Promise<void> => {
    if (!text.trim()) return
    setSending(true)
    try {
      await api.work.steerTask(row.projectId, row.taskId, text)
      setText('')
      setProblem(undefined)
      await reload()
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <aside
      id={TASK_CHAT_ID}
      className="ap-chat"
      aria-label="Write to this task"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="ap-chat__head">
        <h2>
          <MessageSquare aria-hidden="true" /> Write to this task
        </h2>
        <IconButton aria-label="Close (Escape)" size="sm" variant="ghost" onClick={onClose}>
          <X />
        </IconButton>
      </header>
      <p className="ap-muted">
        {live(row) ? 'The next step reads it once, as a note from you. It does not change the task and cannot skip a check.' : 'The task goes on from where it stopped, with your message.'}
      </p>
      <ul className="ap-chat__messages" aria-label="Messages sent to this task">
        {messages.length === 0 ? (
          <li className="ap-muted">{events.loading ? 'Loading…' : events.error ? `Could not read the messages: ${events.error}` : 'Nothing sent yet.'}</li>
        ) : (
          messages.map((m, i) => (
            <li key={`${i}-${m.state}`}>
              <Badge variant={m.state === 'applied' ? 'success' : 'neutral'}>{m.state === 'applied' ? `read by ${m.path ?? 'a step'}` : 'sent'}</Badge> {m.text}
            </li>
          ))
        )}
      </ul>
      <textarea
        ref={box}
        className="ap-chat__box"
        aria-label="Message to the task"
        rows={4}
        value={text}
        maxLength={2000}
        placeholder={live(row) ? 'e.g. Skip the carousel for now and use the existing http client.' : 'e.g. Leave the animations out; they are not what is failing.'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send()
        }}
      />
      <div className="ap-actions">
        <span className="ap-muted">Ctrl or Cmd + Enter</span>
        <Button size="sm" variant="primary" loading={sending} disabled={!text.trim()} onClick={() => void send()}>
          {live(row) ? 'Send' : 'Send and resume'}
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
    </aside>
  )
}
