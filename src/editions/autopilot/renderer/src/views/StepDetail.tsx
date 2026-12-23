import { memo, useMemo, useState, type ReactNode } from 'react'
import { CopyButton, Disclosure, TooltipProvider } from 'aifactory-ui'
import type { AgentToolCall, Run, RunEvent, StepRun } from '@shared/domain'
import type { TaskRow } from '@autopilot/shared/types'
import { ErrorNote, Loading, Section, State } from '../components/ui'
import type { Loadable } from '../hooks'
import { cardFacts, isOutside, linesOf, logOf, outcomeOf, promptPartsText, settingsOf, stepsOfCard, toolCallsOf, toolState, toolSummary, usageOf, verdictOf, type Fact, type LogLine, type StepChoice, type StepVerdict } from '../lib/step-detail'
import type { OrchestrationNode, OrchestrationStatus, Tone } from '../lib/work'

const TONE: Record<OrchestrationStatus, Tone> = { done: 'success', running: 'info', failed: 'error', needs: 'warning', queued: 'neutral' }

interface StepDetailProps {
  row: TaskRow
  cards: readonly OrchestrationNode[]
  choice: StepChoice
  run: Run | undefined
  /** The run that fixes the pull request: a run of its own, read only when its card is open. */
  fix: Loadable<Run | null>
  fixEvents: Loadable<RunEvent[]>
  events: Loadable<RunEvent[]>
  integration: string
  now: number
  onChoose(choice: StepChoice): void
}

/**
 * All that was recorded about the pressed card (ADR-0180): its steps and rounds on the left, and on the right what the open one was told,
 * what it ran, what it answered, with which model and what the app decided about it. Read only, and no model call. Everything a run holds is
 * hostile text, so it is only ever drawn as plain text.
 */
export function StepDetail({ row, cards, choice, run, fix, fixEvents, events, integration, now, onChoose }: StepDetailProps) {
  const fixing = choice.card === 'fixes'
  const card = cards.find((c) => c.id === choice.card)
  const from = fixing ? (fix.data ?? undefined) : run
  const log = (fixing ? fixEvents : events).data
  const steps = useMemo(() => (from ? (fixing ? from.stepRuns : stepsOfCard(choice.card, cards, from.stepRuns)) : []), [from, fixing, choice.card, cards])
  const known = log ?? NONE
  const step = choice.path === undefined ? undefined : from?.stepRuns.find((s) => s.path === choice.path)
  if (fixing && row.fixRunId && fix.loading) return <Loading label="Reading the fix run" />
  if (fixing && fix.error) return <ErrorNote title="Could not read the fix run" onRetry={() => void fix.reload()}>{fix.error}</ErrorNote>
  const lines = from ? linesOf(steps, from, known, now) : []
  // A card with one step needs no list; one that is no step of its own has its overview as the first line.
  const overview = !steps.some((s) => s.path === choice.card) && !choice.card.includes('/')
  const list = lines.length > 1 || (overview && lines.length > 0)
  const problem = (fixing ? fixEvents : events).error
  return (
    <TooltipProvider>
      <div className="ap-record" data-list={list || undefined}>
        {list ? (
          <nav className="ap-record__list" aria-label={`Steps of ${card?.name ?? 'the task'}`}>
            <ul>
              {overview ? (
                <li><button type="button" aria-current={step ? undefined : 'true'} onClick={() => onChoose({ card: choice.card })}><strong>Overview</strong></button></li>
              ) : null}
              {lines.map((l) => (
                <li key={l.path} data-depth={l.depth || undefined}>
                  <button type="button" aria-current={l.path === step?.path ? 'true' : undefined} data-quiet={l.outcome.label === 'Skipped' || undefined} onClick={() => onChoose({ card: choice.card, path: l.path })}>
                    <strong>{l.title}</strong>
                    <State tone={TONE[l.outcome.status]}>{l.detail}</State>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <div className="ap-record__body">
          {problem ? <ErrorNote title="Could not read the log of this run" onRetry={() => void (fixing ? fixEvents : events).reload()}>{problem}</ErrorNote> : null}
          {step && from ? <OneStep key={`${from.id}/${step.path}`} step={step} run={from} events={known} now={step.status === 'running' ? now : 0} /> : <Overview card={choice.card} name={card?.name ?? row.title} row={row} run={from} events={known} integration={integration} hasSteps={lines.length > 0} />}
        </div>
      </div>
    </TooltipProvider>
  )
}

const NONE: RunEvent[] = []

/** The page draws itself again every second while a task runs; a step that ended is drawn once. */
const OneStep = memo(function OneStep({ step, run, events, now }: { step: StepRun; run: Run; events: readonly RunEvent[]; now: number }) {
  const verdict = verdictOf(step, run, events)
  const outcome = outcomeOf(step, verdict)
  const calls = useMemo(() => toolCallsOf(step, events), [step, events])
  const log = useMemo(() => logOf(events, step.path), [step, events])
  const model = Boolean(step.model)
  const ended = step.status !== 'running' && step.status !== 'pending'
  const plan = step.pullRequest?.plan
  const parts = promptPartsText(step)
  const sent = step.command === undefined || step.prompt !== step.command ? step.prompt : undefined
  const ledger = step.ledger
  return (
    <>
      <header className="ap-record__head">
        <h3>{step.title}{step.iteration ? ` · round ${step.iteration}` : ''}</h3>
        <State tone={TONE[outcome.status]}>{outcome.label}</State>
      </header>
      {step.skipReason ? <p className="ap-record__why">It did not run: {step.skipReason}</p> : null}
      {step.error ? <TextBlock title="Why it failed" text={step.error} /> : null}
      {verdict ? <Verdict verdict={verdict} /> : null}
      {step.loopEnd?.held?.length ? <Section title="What did not agree at the end" card={false}><ul className="ap-findings">{step.loopEnd.held.flatMap((h) => h.findings).map((f, i) => <li key={i}>{f}</li>)}</ul></Section> : null}
      {step.command !== undefined ? <TextBlock title="Command it ran" text={step.command} /> : null}
      {ledger ? (
        <Section title="Slices" hint={`${ledger.done.length} of ${ledger.items.length} built.`} card={false}>
          <ol className="ap-findings">{ledger.items.map((item, i) => <li key={i}>{item.title}{ledger.failedChecks.includes(i) ? ' (the checks still failed)' : ledger.done.includes(i) ? ' (built)' : ''}</li>)}</ol>
        </Section>
      ) : null}
      {plan ? <PullRequest plan={plan} /> : null}
      {step.output ? <TextBlock title={step.command !== undefined ? 'What it printed' : model ? 'What it answered' : 'Result'} text={step.output} /> : ended && step.status !== 'skipped' && step.kind !== 'loop' ? <p className="ap-muted">It ended without an answer.</p> : null}
      {model ? <Tools calls={calls} step={step} /> : null}
      {sent ? <TextBlock title="Prompt" hint={parts ? `What filled it, in tokens: ${parts}.` : undefined} text={sent} folded /> : null}
      {model && step.systemPrompt ? <TextBlock title="Instructions sent with the prompt" hint="The role of the step, its skills and the rules the app adds." text={step.systemPrompt} folded /> : null}
      {model && !step.systemPrompt && ended && step.status !== 'skipped' ? <p className="ap-muted">Its instructions were not recorded: the run is from before the app kept them.</p> : null}
      {step.agentNotes?.length ? <Section title="Notes about the session" card={false}><ul className="ap-findings">{step.agentNotes.map((n, i) => <li key={i}>{n}</li>)}</ul></Section> : null}
      <div className="ap-record__facts">
        <Facts title="How it was run" facts={settingsOf(step)} />
        <Facts title="Time and tokens" facts={usageOf(step, now)} />
      </div>
      <Log lines={log} />
    </>
  )
})

/** What the round concluded, and in the words of the check. */
function Verdict({ verdict }: { verdict: StepVerdict }) {
  const said = verdict.unjudged ? 'It gave no clear answer, so it does not count as passed.' : verdict.environment ? 'It could not start on this computer. The code was not at fault.' : verdict.passed ? 'It passed.' : 'It did not pass.'
  return (
    <Section title={`Verdict: ${verdict.label}`} hint={said} card={false}>
      {verdict.findings.length ? <ul className="ap-findings" aria-label="Findings">{verdict.findings.map((f, i) => <li key={i}>{f}</li>)}</ul> : null}
      {verdict.warnings.length ? <><p className="ap-muted">Warnings, which do not hold the task:</p><ul className="ap-findings">{verdict.warnings.map((f, i) => <li key={i}>{f}</li>)}</ul></> : null}
    </Section>
  )
}

function PullRequest({ plan }: { plan: NonNullable<StepRun['pullRequest']>['plan'] }) {
  return (
    <>
      <Facts title="Pull request" facts={[['Title', plan.title], ['From', plan.head], ['Into', plan.base], ['In', plan.repo], ['Draft', plan.draft ? 'Yes' : 'No']]} />
      <TextBlock title="Its description" text={plan.body} folded />
      {plan.files.length ? <TextBlock title="Files it committed" text={plan.files.map((f) => `${f.code} ${f.path}`).join('\n')} folded /> : null}
    </>
  )
}

/** Every command, read, search and change the agent made, in order. */
function Tools({ calls, step }: { calls: readonly AgentToolCall[]; step: StepRun }) {
  const ended = step.status !== 'running'
  // A run from before the app kept them has no calls although the agent took several turns: that is not the same as "used none".
  const unknown = calls.length === 0 && ended && !step.systemPrompt
  return (
    <Section title={<>What it did{calls.length ? <span className="ap-count"> {calls.length}</span> : null}</>} hint={calls.length ? `${toolSummary(calls)}. Press one for its details.${calls.some((c) => c.kind === 'read' || c.kind === 'search') ? ' What it only read or searched is named, its content is not kept.' : ''}` : undefined} card={calls.length > 0}>
      {calls.length ? <ol className="ap-calls">{calls.map((c) => <Tool key={c.id} call={c} step={step} />)}</ol> : step.status === 'skipped' ? null : <p className="ap-muted">{unknown ? 'Its commands and file changes were not recorded: the run is from before the app kept them, or the provider does not report them.' : ended ? 'It used no tool: it answered from what it was given.' : 'Nothing yet.'}</p>}
    </Section>
  )
}

const KIND: Record<string, string> = { execute: 'Command', read: 'Read', edit: 'Change', search: 'Search', fetch: 'Web', delete: 'Delete', move: 'Move', think: 'Note' }

function Tool({ call, step }: { call: AgentToolCall; step: StepRun }) {
  const [open, setOpen] = useState(false)
  const state = toolState(call, step)
  // A call about one file already names it on its line.
  const files = call.locations?.filter((l) => l !== call.title) ?? []
  const inside = Boolean(call.input || call.output || call.diffs?.length || files.length)
  const line = (
    <span className="ap-call">
      <span className="ap-call__kind">{KIND[call.kind ?? ''] ?? (call.kind || 'Tool')}</span>
      <code>{call.title || call.kind}</code>
      {state.status === 'done' ? null : <State tone={TONE[state.status]}>{state.label}</State>}
    </span>
  )
  if (!inside) return <li className="ap-call__plain">{line}</li>
  return (
    <li>
      {/* What is inside is only drawn once it is open: a long step has hundreds of calls. */}
      <Disclosure className="ap-disclosure" summary={line} open={open} onOpenChange={setOpen}>
        {open ? (
          <div className="ap-call__body">
            {call.input ? <TextBlock title="Asked for" text={call.input} /> : null}
            {files.length ? <TextBlock title="Files" text={files.join('\n')} /> : null}
            {call.diffs?.map((d, i) => <Change key={i} diff={d} />)}
            {call.output ? <TextBlock title="Got back" text={call.output} /> : null}
          </div>
        ) : null}
      </Disclosure>
    </li>
  )
}

function Change({ diff }: { diff: NonNullable<AgentToolCall['diffs']>[number] }) {
  return (
    <div className="ap-text">
      <div className="ap-text__head"><h4>Changed {diff.path}</h4></div>
      <pre className="ap-output ap-output--box" tabIndex={0} aria-label={`Change to ${diff.path}`}>
        {diff.oldText ? diff.oldText.split('\n').map((l, i) => <span key={`o${i}`} data-change="removed">- {l}{'\n'}</span>) : null}
        {diff.newText.split('\n').map((l, i) => <span key={`n${i}`} data-change="added">+ {l}{'\n'}</span>)}
      </pre>
    </div>
  )
}

const FOLD_AT = 1200

/** A text of the run, whole, exactly as recorded, with a button that copies it. A long one scrolls in its box, or opens to its full height. */
function TextBlock({ title, hint, text, folded }: { title: string; hint?: string; text: string; folded?: boolean }) {
  const [whole, setWhole] = useState(false)
  const long = text.length > FOLD_AT || text.split('\n', 20).length > 14
  return (
    <section className="ap-text" aria-label={title}>
      <div className="ap-text__head">
        <div><h4>{title}</h4>{hint ? <p>{hint}</p> : null}</div>
        <span className="ap-muted">{text.length.toLocaleString()} characters</span>
        {long ? <button type="button" className="ap-link" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? 'Show less' : 'Show all'}</button> : null}
        <CopyButton text={text} labels={{ copy: `Copy: ${title}`, copied: 'Copied' }} />
      </div>
      <pre className="ap-output ap-output--box" data-size={whole ? 'whole' : folded ? 'small' : undefined} tabIndex={0} aria-label={title}>{text}</pre>
    </section>
  )
}

function Facts({ title, facts }: { title: string; facts: readonly Fact[] }) {
  if (facts.length === 0) return null
  return (
    <Section title={title} card={false}>
      <dl className="ap-checked">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </Section>
  )
}

function Log({ lines, title = 'Log of this step' }: { lines: readonly LogLine[]; title?: string }) {
  if (lines.length === 0) return null
  return (
    <Section title={<>{title}<span className="ap-count"> {lines.length}</span></>} card={false}>
      <ol className="ap-log">
        {lines.map((l, i) => (
          <li key={i} data-tone={l.tone}>
            <time dateTime={new Date(l.at).toISOString()}>{new Date(l.at).toLocaleTimeString()}</time>
            <div><span>{l.text}</span>{l.more ? <pre className="ap-output">{l.more}</pre> : null}</div>
          </li>
        ))}
      </ol>
    </Section>
  )
}

/** The task as a whole, or a card that is no step of the run (its checks on GitHub, the approval, the merge, the tracker). */
const Overview = memo(function Overview({ card, name, row, run, events, integration, hasSteps }: { card: string; name: string; row: TaskRow; run: Run | undefined; events: readonly RunEvent[]; integration: string; hasSteps: boolean }): ReactNode {
  const whole = card === 'task' || card === 'fixes'
  const log = useMemo(() => (whole ? logOf(events) : isOutside(card) ? logOf(events).filter((l) => /pull request|Pushed/i.test(l.text)) : []), [events, whole, card])
  return (
    <>
      <header className="ap-record__head"><h3>{name}</h3></header>
      {isOutside(card) ? <p className="ap-record__why">This happens outside the run, on GitHub or in your task tool, so there is no prompt and no command of the app to show.</p> : hasSteps ? <p className="ap-record__why">Pick a step to see what it was told, what it ran and what it answered.</p> : whole ? null : <p className="ap-record__why">It has not run, so there is nothing to show yet.</p>}
      {card === 'fixes' && (row.fixAttempts ?? 0) > 1 ? <p className="ap-muted">Each fix is a run of its own. The app keeps the link to the last one, so that is the one shown.</p> : null}
      {card === 'fixes' && !row.fixRunId ? <p className="ap-muted">The last fix has ended and the task no longer points to its run.</p> : null}
      {!run && whole && card === 'task' ? <p className="ap-muted">{row.runId ? 'The run of this task can no longer be read.' : 'The task has not started, so nothing has run yet.'}</p> : null}
      <Facts title="Facts" facts={cardFacts(card, row, run, integration)} />
      {run?.error && whole ? <TextBlock title="Why the run stopped" text={run.error} /> : null}
      {whole && run?.input ? <TextBlock title="What it was asked to do" text={run.input} /> : null}
      <Log lines={log} title={whole ? 'Log of the run' : 'Log'} />
    </>
  )
})
