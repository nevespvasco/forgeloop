import { useDeferredValue, useEffect, useRef, useState } from 'react'
import type { StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { CopyButton } from '@/components/CopyButton'
import { Markdown } from '@/components/Markdown'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { RatingButtons } from '@/components/RatingButtons'
import { ThinkingIndicator } from '@/components/ThinkingIndicator'
import { exitLabel } from '@/lib/runs'
import { DeviceOutput } from './DeviceOutput'
import { PullRequestPlanView } from './PullRequestPlanView'
import { SendToMenu } from './publish'

const THINKING_PHASES = ['Reading the prompt', 'Thinking', 'Working it out'] as const

type View = 'rendered' | 'raw'
type Section = 'output' | 'prompt'

interface Props {
  step: StepRun
  /** Needed to show a device step's screenshots. */
  runId?: string
  onSaveToMemory(step: StepRun): void
}

/** Terminal-style view of a command step: the command, its combined output and how it exited. */
export function TerminalOutput({ step, label = 'Terminal output' }: { step: StepRun; label?: string }) {
  const output = useDeferredValue(step.output)
  const live = step.status === 'running'
  const exit = exitLabel(step.exitCode)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = scroller.current
    if (live && el && pinned.current) el.scrollTop = el.scrollHeight
  }, [output, live])

  return (
    <div className="step-output">
      <div className="step-output__bar">
        <span className="step-output__label"><Icon name="terminal" size={14} /> {label}</span>
        {exit ? <span className={`exit-chip exit-chip--${exit.tone}`}>{exit.text}</span> : null}
        <span className="spacer" />
        <CopyButton text={() => step.output} label="Copy output" />
      </div>
      <div
        ref={scroller}
        className="terminal"
        tabIndex={0}
        role="log"
        aria-label="Command output"
        aria-live={live ? 'off' : undefined}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {step.kind === 'command' || step.command ? (
          <div className="terminal__command"><span className="terminal__prompt" aria-hidden="true">$</span> {step.command || '(no command)'}</div>
        ) : null}
        {output === '' ? (
          <p className="terminal__empty">{live ? 'Waiting for output…' : 'No output.'}</p>
        ) : (
          <pre className="terminal__text">{output}</pre>
        )}
        {live && output !== '' ? <span className="step-output__cursor" aria-hidden="true" /> : null}
      </div>
    </div>
  )
}

/** What a pull-request step did (or was about to do when it stopped), once it is no longer waiting for the user. */
function PullRequestOutput({ step }: { step: StepRun }) {
  const pr = step.pullRequest
  if (!pr) return null
  const result = pr.result
  return (
    <div className="pr-output">
      {result ? (
        <p className="pr-output__result">
          <Icon name="checkCircle" size={16} />
          <span>
            Pull request #{result.number} {result.existing ? 'was already open and has the new commits' : 'opened'}
          </span>
          <Button size="sm" variant="ghost" icon="external" onClick={() => void window.open(result.url, '_blank', 'noopener,noreferrer')}>
            Open on GitHub
          </Button>
        </p>
      ) : null}
      <PullRequestPlanView plan={pr.plan} done={!!result} />
    </div>
  )
}

/** Output / prompt viewer for one step. Streams live while the step runs. */
export function StepOutput({ step, runId, onSaveToMemory }: Props) {
  if (step.kind === 'command') return <TerminalOutput step={step} />
  if (step.kind === 'device') return <DeviceOutput {...(runId ? { runId } : {})} step={step} />
  // While the plan waits for approval the approval panel shows it; afterwards this is the record of it.
  if (step.kind === 'pull-request' && step.pullRequest && step.status !== 'running' && step.status !== 'awaiting-approval') return <PullRequestOutput step={step} />
  return <ModelOutput step={step} runId={runId} onSaveToMemory={onSaveToMemory} />
}

function ModelOutput({ step, runId, onSaveToMemory }: Props) {
  const [section, setSection] = useState<Section>('output')
  const [view, setView] = useState<View>('rendered')
  const output = useDeferredValue(step.output)
  const live = step.status === 'running'
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Follow the stream unless the user scrolled up to read.
  useEffect(() => {
    const el = scroller.current
    if (live && el && pinned.current) el.scrollTop = el.scrollHeight
  }, [output, live])

  return (
    <div className="step-output">
      <div className="step-output__bar">
        <Segmented<Section>
          size="sm"
          label="Show"
          value={section}
          options={[
            { value: 'output', label: 'Output' },
            { value: 'prompt', label: 'Prompt sent' }
          ]}
          onChange={setSection}
        />
        {section === 'output' ? (
          <Segmented<View>
            size="sm"
            label="Output format"
            value={view}
            options={[
              { value: 'rendered', label: 'Markdown' },
              { value: 'raw', label: 'Raw' }
            ]}
            onChange={setView}
          />
        ) : null}
        <span className="spacer" />
        <CopyButton text={() => (section === 'output' ? step.output : (step.prompt ?? ''))} label={section === 'output' ? 'Copy output' : 'Copy prompt'} />
        {section === 'output' ? (
          <Button size="sm" variant="ghost" icon="bookmark" disabled={step.output.trim() === ''} onClick={() => onSaveToMemory(step)}>
            Save to memory
          </Button>
        ) : null}
        {section === 'output' ? <SendToMenu step={step} size="sm" /> : null}
        {section === 'output' && !live && step.output.trim() !== '' && runId ? <RatingButtons id={`${runId}:${step.path}`} /> : null}
      </div>

      {section === 'prompt' ? (
        step.prompt ? (
          <pre className="step-output__raw" tabIndex={0} aria-label="Rendered prompt">{step.prompt}</pre>
        ) : (
          <p className="faint step-output__empty">The prompt is recorded when the step starts.</p>
        )
      ) : (
        <div
          ref={scroller}
          className="step-output__scroll"
          tabIndex={0}
          aria-label="Step output"
          aria-live={live ? 'off' : undefined}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
        >
          {output === '' ? (
            live ? (
              <div className="step-output__empty"><ThinkingIndicator phases={THINKING_PHASES} /></div>
            ) : (
              <p className="faint step-output__empty">No output.</p>
            )
          ) : view === 'rendered' ? (
            <Markdown source={output} streaming={live} />
          ) : (
            <pre className="step-output__raw">{output}</pre>
          )}
          {live && output !== '' ? <span className="step-output__cursor" aria-hidden="true" /> : null}
        </div>
      )}
    </div>
  )
}
