import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PublishPreview, PublishRequest, StepRun, WorkOrigin } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { Icon } from '@/components/Icon'
import { KeyValue } from '@/components/KeyValue'
import { Menu } from '@/components/Menu'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { publishChoices, publishRequest, type PublishChoice } from '@/lib/publish'
import { useCatalog } from '@/state/catalog'
import { useToasts } from '@/state/toasts'

interface PublishScope {
  runId: string
  origin: WorkOrigin | undefined
  /** Whether the run can be published at all: it has stopped and at least one step produced output. */
  ready: boolean
}

const Scope = createContext<PublishScope | null>(null)

/** Lets any step under a run offer "Send to…" without threading props through the timeline. */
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
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body"><div className="callout__title">Nothing can be sent yet</div>{state.message}</div>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <div className="publish">
          <KeyValue
            layout="inline"
            items={[
              { label: 'To', value: state.preview.destination },
              { label: 'Page title', value: state.preview.title },
              { label: 'Size', value: formatBytes(state.preview.bytes), mono: true }
            ]}
          />
          {state.preview.truncated ? (
            <div className="callout callout--warning" role="note">
              <Icon name="alert" size={16} />
              <div className="callout__body">The text is longer than the destination accepts, so it was cut. Only what is shown below is sent.</div>
            </div>
          ) : null}
          <CodeBlock label="Text that will be sent" maxHeight="lg" copy empty="(nothing to send)">{state.preview.body}</CodeBlock>
          <p className="faint publish__note">Mentions such as @name can notify people when posted. Edit the step's output first if that is not what you want.</p>
        </div>
      ) : null}
      {sendError ? (
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body"><div className="callout__title">Could not send</div>{sendError}</div>
        </div>
      ) : null}
    </Modal>
  )
}

/**
 * "Send to…" for a whole run (its last finished step) or, with `step`, for that step's output.
 * Renders nothing outside a run, or while there is nothing to send.
 */
export function SendToMenu({ step, size = 'md', variant = 'ghost' }: { step?: StepRun; size?: 'sm' | 'md'; variant?: 'secondary' | 'ghost' }) {
  const scope = useContext(Scope)
  const integrations = useCatalog((s) => s.settings.data?.integrations)
  const [open, setOpen] = useState<{ request: PublishRequest; choice: PublishChoice } | null>(null)
  if (!scope?.ready) return null
  if (step && (step.status !== 'succeeded' || step.output.trim() === '' || step.kind === 'loop' || step.kind === 'parallel')) return null

  const choices = publishChoices(scope.origin, integrations)
  return (
    <>
      <Menu
        label="Send output to…"
        icon="send"
        variant={variant}
        size={size}
        align={step ? 'end' : 'start'}
        items={choices.map((choice) => ({
          id: choice.id,
          label: choice.disabledReason ? `${choice.label} (${choice.disabledReason})` : choice.label,
          icon: choice.icon,
          disabled: choice.disabledReason !== undefined,
          onSelect: () => setOpen({ choice, request: publishRequest(scope.runId, choice.target, step?.path) })
        }))}
      />
      <PublishDialog request={open?.request ?? null} choice={open?.choice ?? null} onClose={() => setOpen(null)} />
    </>
  )
}
