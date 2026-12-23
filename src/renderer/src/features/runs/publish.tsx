import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PublishPreview, PublishRequest, StepRun, WorkOrigin } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { publishChoices, publishRequest, type PublishChoice } from '@/lib/publish'
import { useCatalog } from '@/state/catalog'
import { useToasts } from '@/state/toasts'
import { Callout } from '@/components/Callout'

interface PublishScope {
  runId: string
  origin: WorkOrigin | undefined
  /** Whether the run can be published at all: it has stopped and at least one step produced output. */
  ready: boolean
}

const Scope = createContext<PublishScope | null>(null)

/** Lets any step under a run offer to send its answer without threading props through the timeline. */
export function PublishScopeProvider({ runId, origin, ready, children }: PublishScope & { children: ReactNode }) {
  const value = useMemo(() => ({ runId, origin, ready }), [runId, origin, ready])
  return <Scope.Provider value={value}>{children}</Scope.Provider>
}

type PreviewState = { status: 'loading' } | { status: 'ready'; preview: PublishPreview } | { status: 'error'; message: string }

/** Shows exactly what will be sent; nothing leaves the computer until "Send" is pressed. */
export function PublishDialog({ request, choice, onClose }: { request: PublishRequest | null; choice: PublishChoice | null; onClose(): void }) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string>()
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!request) return
    let cancelled = false
    setState({ status: 'loading' })
    setSendError(undefined)
    api.integrations.previewPublish(request).then(
      (preview) => !cancelled && setState({ status: 'ready', preview }),
      (error: unknown) => !cancelled && setState({ status: 'error', message: errorMessage(error) })
    )
    return () => {
      cancelled = true
    }
  }, [request])

  const send = async (): Promise<void> => {
    if (!request || state.status !== 'ready') return
    setSending(true)
    setSendError(undefined)
    try {
      const result = await api.integrations.publish(request, state.preview.digest)
      const url = result.url
      useToasts.getState().push({
        kind: 'success',
        title: `Sent to ${result.destination}`,
        message: formatBytes(result.bytes),
        ...(url ? { action: { label: 'Open', run: () => void window.open(url, '_blank', 'noopener,noreferrer') } } : {})
      })
      onClose()
    } catch (error) {
      setSendError(errorMessage(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <Modal
      open={request !== null}
      onClose={onClose}
      title={choice?.label ?? 'Send'}
      description="Check the text below. It is sent exactly as shown, to the destination shown."
      size="lg"
      initialFocus={cancelRef}
      footer={
        <>
          <Button ref={cancelRef} onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="send" loading={sending} disabled={state.status !== 'ready'} onClick={() => void send()}>Send</Button>
        </>
      }
    >
      {state.status === 'loading' ? <SkeletonBlock rows={7} label="Preparing the preview" /> : null}
      {state.status === 'error' ? (
        <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Nothing can be sent yet">
{state.message}
</Callout>
      ) : null}
      {state.status === 'ready' ? (
        <div className="publish">
          <dl className="publish__facts">
            <div><dt>To</dt><dd>{state.preview.destination}</dd></div>
            {state.preview.title ? <div><dt>Page title</dt><dd>{state.preview.title}</dd></div> : null}
            <div><dt>Size</dt><dd className="mono">{formatBytes(state.preview.bytes)}</dd></div>
          </dl>
          {state.preview.truncated ? (
            <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />}>
The text is longer than the destination accepts, so it was cut. Only what is shown below is sent.
</Callout>
          ) : null}
          <pre className="publish__body" tabIndex={0} aria-label="Text that will be sent">{state.preview.body}</pre>
          <p className="muted">Mentions such as @name can notify people when posted. Edit the step's output first if that is not what you want.</p>
        </div>
      ) : null}
      {sendError ? (
        <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Could not send">
{sendError}
</Callout>
      ) : null}
    </Modal>
  )
}

/** Whether there is an answer that can be sent: the run's last one or, with `step`, that step's. */
export function useCanSend(step?: StepRun): boolean {
  const scope = useContext(Scope)
  if (!scope?.ready) return false
  return !step || (step.status === 'succeeded' && step.output.trim() !== '' && step.kind !== 'loop' && step.kind !== 'parallel')
}

/** Where to send the run's last answer or, with `step`, that step's. A place that is not set up says what is missing. */
export function SendToDialog({ step, open, onClose }: { step?: StepRun; open: boolean; onClose(): void }) {
  const scope = useContext(Scope)
  const integrations = useCatalog((s) => s.settings.data?.integrations)
  const [chosen, setChosen] = useState<{ request: PublishRequest; choice: PublishChoice } | null>(null)
  if (!scope) return null
  return (
    <>
      <Modal open={open} onClose={onClose} title="Send the answer to…" description="You see the exact text before anything is sent." size="sm" footer={<Button onClick={onClose}>Cancel</Button>}>
        <ul className="publish__choices">
          {publishChoices(scope.origin, integrations).map((choice) => (
            <li key={choice.id}>
              <Button
                icon={choice.icon}
                disabled={choice.disabledReason !== undefined}
                onClick={() => {
                  onClose()
                  setChosen({ choice, request: publishRequest(scope.runId, choice.target, step?.path) })
                }}
              >
                {choice.label}
              </Button>
              {choice.disabledReason ? <p className="field__hint">{choice.disabledReason}</p> : null}
            </li>
          ))}
        </ul>
      </Modal>
      <PublishDialog request={chosen?.request ?? null} choice={chosen?.choice ?? null} onClose={() => setChosen(null)} />
    </>
  )
}
