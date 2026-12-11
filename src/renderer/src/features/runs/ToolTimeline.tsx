import { useState } from 'react'
import type { AgentToolCall } from '@shared/domain'
import type { Tone } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { Collapse } from '@/components/Collapse'
import { Icon, type IconName } from '@/components/Icon'
import { MetaRow } from '@/components/MetaRow'
import { SectionHeading } from '@/components/SectionHeading'
import { ShimmerText } from '@/components/ShimmerText'
import { StatusLabel } from '@/components/StatusLabel'
import { collapseDiff, diffLines, diffStats } from '@/lib/diff'
import { DiffView } from './DiffView'

/** Calls shown at once: a long agent run makes hundreds. The newest stay in view; the earlier ones fold behind a button. */
const VISIBLE_CALLS = 30

const KIND_ICON: Record<string, IconName> = {
  read: 'eye', edit: 'edit', delete: 'trash', move: 'arrowRightSmall', search: 'search', execute: 'terminal', think: 'sparkles', fetch: 'cloud', switch_mode: 'sliders'
}
const STATUS_LABEL: Record<NonNullable<AgentToolCall['status']>, string> = { pending: 'Waiting', in_progress: 'Running', completed: 'Done', failed: 'Failed' }
const STATUS_TONE: Record<NonNullable<AgentToolCall['status']>, Tone> = { pending: 'neutral', in_progress: 'info', completed: 'success', failed: 'error' }

function Call({ call }: { call: AgentToolCall }) {
  // A failure opens by itself: what went wrong is the one thing worth seeing without a click.
  const [open, setOpen] = useState(call.status === 'failed')
  const detail = (call.diffs?.length ?? 0) > 0 || !!call.output || !!call.input || (call.locations?.length ?? 0) > 0
  const status = call.status ?? 'pending'
  const id = `tool-${call.id}`
  return (
    <li className={`toolcall toolcall--${status}`}>
      <button type="button" className="toolcall__head" aria-expanded={detail ? open : undefined} aria-controls={detail ? id : undefined} disabled={!detail} onClick={() => setOpen((v) => !v)}>
        <Icon name={status === 'completed' ? 'checkCircle' : status === 'failed' ? 'errorCircle' : (KIND_ICON[call.kind ?? ''] ?? 'zap')} size={14} />
        <span className="toolcall__title">{call.title || call.kind || 'Tool call'}</span>
        <StatusLabel tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</StatusLabel>
        {detail ? <Icon name="chevronRight" size={14} className="chevron-turn" /> : null}
      </button>
      {detail ? (
        <Collapse open={open} id={id}>
          <div className="toolcall__body">
            {call.input ? <CodeBlock label="What it was asked to do" maxHeight="sm">{call.input}</CodeBlock> : null}
            {call.locations?.length ? <MetaRow items={call.locations} /> : null}
            {call.diffs?.map((d, i) => {
              const ops = diffLines(d.oldText ?? '', d.newText)
              return <DiffView key={i} rows={collapseDiff(ops)} stats={diffStats(ops)} label={`Change to ${d.path}`} />
            })}
            {call.output ? <CodeBlock label="Terminal output" maxHeight="sm">{call.output}</CodeBlock> : null}
          </div>
        </Collapse>
      ) : null}
    </li>
  )
}

/** What an ACP agent did during a step: one row per tool call, with its edits and terminal output on demand. Text is the agent's own. */
export function ToolTimeline({ calls }: { calls: readonly AgentToolCall[] | undefined }) {
  const [all, setAll] = useState(false)
  if (!calls?.length) return null
  const working = calls.some((c) => c.status === 'in_progress')
  const hidden = all ? 0 : Math.max(0, calls.length - VISIBLE_CALLS)
  const shown = hidden > 0 ? calls.slice(hidden) : calls
  return (
    <section className="toolcalls" aria-label="Agent tool calls">
      <SectionHeading as="h4" size="sub" count={calls.length}>{working ? <ShimmerText>Using tools…</ShimmerText> : 'Tool calls'}</SectionHeading>
      {hidden > 0 ? <Button variant="link" onClick={() => setAll(true)}>Show {hidden} more (earlier calls)</Button> : null}
      <ul className="toolcalls__list">
        {shown.map((call) => <Call key={call.id} call={call} />)}
      </ul>
    </section>
  )
}
