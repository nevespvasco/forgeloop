import { useDeferredValue, useEffect, useRef, useState } from 'react'
import type { StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { CopyButton } from '@/components/CopyButton'
import { Markdown } from '@/components/Markdown'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { exitLabel } from '@/lib/runs'
import { SendToMenu } from './publish'

type View = 'rendered' | 'raw'
type Section = 'output' | 'prompt'

interface Props {
  step: StepRun
  onSaveToMemory(step: StepRun): void
}

/** Terminal-style view of a command step: the command, its combined output and how it exited. */
function TerminalOutput({ step }: { step: StepRun }) {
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
        <span className="step-output__label"><Icon name="terminal" size={14} /> Terminal output</span>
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
        <div className="terminal__command"><span className="terminal__prompt" aria-hidden="true">$</span> {step.command || '(no command)'}</div>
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

/** Output / prompt viewer for one step. Streams live while the step runs. */
export function StepOutput({ step, onSaveToMemory }: Props) {
  if (step.kind === 'command') return <TerminalOutput step={step} />
  return <ModelOutput step={step} onSaveToMemory={onSaveToMemory} />
}

function ModelOutput({ step, onSaveToMemory }: Props) {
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
            <p className="faint step-output__empty">
              {live ? <><Icon name="clock" size={13} /> Waiting for the first tokens…</> : 'No output.'}
            </p>
          ) : view === 'rendered' ? (
            <Markdown source={output} />
          ) : (
            <pre className="step-output__raw">{output}</pre>
          )}
          {live && output !== '' ? <span className="step-output__cursor" aria-hidden="true" /> : null}
        </div>
      )}
    </div>
  )
}
