import { useState } from 'react'
import type { AgentToolCall } from '@shared/domain'
import { Icon, type IconName } from '@/components/Icon'
import { collapseDiff, diffLines, diffStats } from '@/lib/diff'
import { DiffView } from './DiffView'

const KIND_ICON: Record<string, IconName> = {
  read: 'eye', edit: 'edit', delete: 'trash', move: 'arrowRightSmall', search: 'search', execute: 'terminal', think: 'sparkles', fetch: 'cloud', switch_mode: 'sliders'
}
const STATUS_LABEL: Record<NonNullable<AgentToolCall['status']>, string> = { pending: 'Waiting', in_progress: 'Running', completed: 'Done', failed: 'Failed' }

function Call({ call }: { call: AgentToolCall }) {
  const [open, setOpen] = useState(false)
  const detail = (call.diffs?.length ?? 0) > 0 || !!call.output || !!call.input || (call.locations?.length ?? 0) > 0
  const status = call.status ?? 'pending'
  const id = `tool-${call.id}`
  return (
    <li className={`toolcall toolcall--${status}`}>
      <button type="button" className="toolcall__head" aria-expanded={detail ? open : undefined} aria-controls={detail ? id : undefined} disabled={!detail} onClick={() => setOpen((v) => !v)}>
        <Icon name={KIND_ICON[call.kind ?? ''] ?? 'zap'} size={14} />
        <span className="toolcall__title">{call.title || call.kind || 'Tool call'}</span>
        <span className={`toolcall__status toolcall__status--${status}`}>{STATUS_LABEL[status]}</span>
        {detail ? <Icon name={open ? 'chevronUp' : 'chevronDown'} size={14} /> : null}
      </button>
      {open && detail ? (
        <div className="toolcall__body" id={id}>
          {call.input ? <pre className="toolcall__text" tabIndex={0} aria-label="What it was asked to do">{call.input}</pre> : null}
          {call.locations?.length ? <p className="faint toolcall__locations">{call.locations.join(' · ')}</p> : null}
          {call.diffs?.map((d, i) => {
            const ops = diffLines(d.oldText ?? '', d.newText)
            return <DiffView key={i} rows={collapseDiff(ops)} stats={diffStats(ops)} label={`Change to ${d.path}`} />
          })}
          {call.output ? <pre className="toolcall__text" tabIndex={0} aria-label="Terminal output">{call.output}</pre> : null}
        </div>
      ) : null}
    </li>
  )
}

/** What an ACP agent did during a step: one row per tool call, with its edits and terminal output on demand. Text is the agent's own. */
export function ToolTimeline({ calls }: { calls: readonly AgentToolCall[] | undefined }) {
  if (!calls?.length) return null
  return (
    <section className="toolcalls" aria-label="Agent tool calls">
      <h4 className="toolcalls__title">Tool calls · {calls.length}</h4>
      <ul className="toolcalls__list">
        {calls.map((call) => <Call key={call.id} call={call} />)}
      </ul>
    </section>
  )
}
