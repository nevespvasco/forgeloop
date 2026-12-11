import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState } from '@/components/EmptyState'
import { Kbd } from '@/components/Kbd'
import { RelativeTime } from '@/components/RelativeTime'
import { StatusDot } from '@/components/StatusLabel'
import { isTypingTarget } from '@/lib/hotkeys'
import { moveSelection, pendingDecisions, selectionAfterRemoval, type Decision } from '@/lib/decisions'
import { useFlipList } from '@/lib/flip'
import { useLeaving } from '@/lib/presence'
import { openRun, useRuns } from '@/state/runs'
import { gateLabel, GatePanel } from '../runs/GatePanel'

/**
 * Everything waiting on you, in one list, each answerable in place. Built from the live runs, so it updates with the run
 * events and needs no polling; answers go through the same panels, and so the same approval API, as the run console.
 */
export function DecisionsTab() {
  const live = useRuns((s) => s.live)
  const decisions = useMemo(() => pendingDecisions(live), [live])
  const shown = useLeaving(decisions, (d) => d.key)
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [expanded, setExpanded] = useState<string | undefined>(undefined)
  const previousKeys = useRef<string[]>([])
  const listRef = useRef<HTMLUListElement>(null)

  // When the selected one is answered, the next one takes its place, so a run of answers never loses the cursor.
  useEffect(() => {
    const keys = decisions.map((d) => d.key)
    if (selected !== undefined && !keys.includes(selected)) {
      const next = selectionAfterRemoval(previousKeys.current, selected, keys)
      setSelected(next)
      setExpanded((open) => (open === selected ? next : open && keys.includes(open) ? open : undefined))
    } else if (selected === undefined && keys[0] !== undefined) {
      setSelected(keys[0])
    }
    previousKeys.current = keys
  }, [decisions, selected])

  useFlipList(listRef, decisions.map((d) => d.key).join('|'))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // A key typed into an answer field is that field's, not a list shortcut.
      if (isTypingTarget(event.target)) return
      const keys = decisions.map((d) => d.key)
      if (event.key === 'Enter' && selected) {
        event.preventDefault()
        setExpanded((open) => (open === selected ? undefined : selected))
        return
      }
      if (event.key === 'Escape' && expanded) {
        setExpanded(undefined)
        return
      }
      const to = moveSelection(selected ? keys.indexOf(selected) : 0, keys.length, event.key)
      if (to === undefined) return
      event.preventDefault()
      const next = keys[to]
      setSelected(next)
      if (next) listRef.current?.querySelector<HTMLElement>(`[data-decision="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [decisions, selected, expanded])

  if (shown.length === 0) {
    return (
      <div className="work__fill">
        <EmptyState icon="inbox" title="Nothing needs you" description="When a run waits for an approval, an answer or a decision, it shows up here and you can answer it without opening the run." />
      </div>
    )
  }

  return (
    <div className="work__fill decisions">
      <p className="decisions__hint faint">
        <Kbd shortcut="j" /> <Kbd shortcut="k" /> to move, <Kbd shortcut="Enter" /> to open a row. Answer in the row.
      </p>
      <ul ref={listRef} className="decisions__list" aria-label="Waiting for you">
        {shown.map(({ item: d, leaving }) => (
          <DecisionRow
            key={d.key}
            decision={d}
            leaving={leaving}
            selected={selected === d.key}
            open={expanded === d.key}
            onSelect={() => setSelected(d.key)}
            onToggle={() => {
              setSelected(d.key)
              setExpanded((open) => (open === d.key ? undefined : d.key))
            }}
          />
        ))}
      </ul>
    </div>
  )
}

function DecisionRow({ decision: d, leaving, selected, open, onSelect, onToggle }: { decision: Decision; leaving: boolean; selected: boolean; open: boolean; onSelect(): void; onToggle(): void }) {
  return (
    <Card
      as="li"
      flush
      className="decision"
      data-selected={selected || undefined}
      data-flip-key={d.key}
      data-decision={d.key}
      data-closing={leaving || undefined}
      onMouseEnter={onSelect}
    >
      <Disclosure
        variant="row"
        open={open}
        onToggle={onToggle}
        label={
          <>
            <StatusDot tone="accent" />
            <span className="decision__what">
              <span className="decision__factory truncate">{d.factoryName}</span>
              <span className="decision__step truncate">{d.step.title}</span>
            </span>
          </>
        }
        aside={
          <>
            <Badge>{gateLabel(d.step, d.gate)}</Badge>
            <RelativeTime at={d.since} live className="decision__since faint" />
          </>
        }
      >
        <div className="decision__body">
          <GatePanel runId={d.runId} step={d.step} gate={d.gate} projectPath={d.projectPath} />
        </div>
      </Disclosure>
      <div className="decision__open">
        <Button size="sm" variant="ghost" icon="arrowRightSmall" onClick={() => openRun(d.factoryId, d.runId)}>
          Open run
        </Button>
      </div>
    </Card>
  )
}
