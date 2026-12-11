import { useEffect, useMemo, useState } from 'react'
import { DecisionInbox } from '@nevespvasco/dark-ui-kit'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState } from '@/components/EmptyState'
import { Kbd } from '@/components/Kbd'
import { useNow } from '@/lib/clock'
import { pendingDecisions } from '@/lib/decisions'
import { toInboxDecisions } from '@/kit/decisions'
import { openRun, useRuns } from '@/state/runs'
import { gateLabel, GatePanel } from '../../runs/GatePanel'

/**
 * Everything waiting on you, in the kit's decision list. Built from the live runs, so it updates with the run events and needs
 * no polling. "Answer here" opens the same panel, and so the same approval API, as the run console, right under the list.
 */
export function DecisionsTab() {
  const live = useRuns((s) => s.live)
  const decisions = useMemo(() => pendingDecisions(live), [live])
  const now = useNow()
  const [answering, setAnswering] = useState<string | undefined>(undefined)
  const items = useMemo(
    () => toInboxDecisions(decisions.map((d) => ({ key: d.key, factoryName: d.factoryName, stepTitle: d.step.title, asks: gateLabel(d.step, d.gate), since: d.since })), now),
    [decisions, now]
  )
  const current = decisions.find((d) => d.key === answering)

  // Answered by someone else, or by the panel itself: the row is gone, so the panel goes too.
  useEffect(() => {
    if (answering && !current) setAnswering(undefined)
  }, [answering, current])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && answering) setAnswering(undefined)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [answering])

  if (decisions.length === 0) {
    return (
      <div className="work__fill">
        <EmptyState icon="inbox" title="Nothing needs you" description="When a run waits for an approval, an answer or a decision, it shows up here and you can answer it without opening the run." />
      </div>
    )
  }

  return (
    <div className="work__fill decisions">
      <DecisionInbox
        className="decisions__inbox"
        aria-label="Waiting for you"
        decisions={items}
        persistent
        formatHeading={(n) => `${n} ${n === 1 ? 'thing needs' : 'things need'} you`}
        onDecide={(item, answer) => {
          if (answer.kind !== 'option') return
          const decision = decisions.find((d) => d.key === item.id)
          if (!decision) return
          if (answer.option.id === 'open') openRun(decision.factoryId, decision.runId)
          else setAnswering(item.id)
        }}
      />
      {current ? (
        <Card as="section" className="decisions__answer" aria-label={`Answer: ${current.factoryName}, ${current.step.title}`}>
          <div className="decisions__answer-head">
            <strong>{current.factoryName}</strong>
            <span className="faint">{current.step.title}</span>
            <span className="spacer" />
            <span className="faint"><Kbd shortcut="Escape" /> to close</span>
            <Button size="sm" variant="ghost" onClick={() => setAnswering(undefined)}>Close</Button>
          </div>
          <GatePanel runId={current.runId} step={current.step} gate={current.gate} projectPath={current.projectPath} />
        </Card>
      ) : null}
    </div>
  )
}
