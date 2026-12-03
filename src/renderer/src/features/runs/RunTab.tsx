import { useEffect, useMemo, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { isActiveStatus } from '@/lib/runReducer'
import { navigate } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { pickProjectFolder } from '@/features/factories/factoryActions'
import { describeMissingFolder, folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { RunConsole } from './RunConsole'
import { useRunDraft, useRunDrafts } from './runDraft'

/** The run shown when the URL names none: the newest active run, else the newest run. */
function useDefaultRunId(factoryId: string): string | undefined {
  const live = useRuns((s) => s.live)
  const finished = useRuns((s) => s.finishedTick)
  const { data } = useAsync(() => api.runs.list({ factoryId, limit: 1 }), [factoryId, finished])
  const mine = Object.values(live)
    .map((l) => l.run)
    .filter((r) => r.factoryId === factoryId)
    .sort((a, b) => b.startedAt - a.startedAt)
  return mine.find((r) => isActiveStatus(r.status))?.id ?? mine[0]?.id ?? data?.[0]?.id
}

interface Props {
  factory: Factory
  runId: string | undefined
  /** Stores a project folder chosen from the "no folder" notice. */
  onProjectPath(path: string): void
}

/** Shown above the Run button when steps read the project but the factory has no folder, so the run never starts blind. */
function MissingFolderNotice({ factory, onProjectPath }: { factory: Factory; onProjectPath(path: string): void }) {
  const uses = useMemo(() => missingFolderUses(factory), [factory])
  const [picking, setPicking] = useState(false)
  if (uses.length === 0) return null
  const blocks = folderBlocksRun(uses)
  const titles = uses.map((use) => use.title).join(', ')

  const choose = async (): Promise<void> => {
    setPicking(true)
    try {
      const picked = await pickProjectFolder()
      if (picked) onProjectPath(picked)
    } finally {
      setPicking(false)
    }
  }

  return (
    <div className={`callout ${blocks ? 'callout--warning' : 'callout--info'} run-form__folder`} role="status" data-missing-folder>
      <Icon name={blocks ? 'alert' : 'folder'} size={16} />
      <div className="callout__body">
        <p>
          <strong>No project folder.</strong> {describeMissingFolder(uses)}{' '}
          <span className="muted">({uses.length === 1 ? 'step' : 'steps'}: {titles})</span>
        </p>
        <div className="row">
          <Button size="sm" icon="folder" loading={picking} onClick={() => void choose()}>Choose folder…</Button>
          <button type="button" className="link-button" onClick={() => navigate({ page: 'factory', id: factory.id, tab: 'context' })}>
            Open the Context tab
          </button>
        </div>
      </div>
    </div>
  )
}

export function RunTab({ factory, runId, onProjectPath }: Props) {
  const draft = useRunDraft(factory.id)
  const patch = useRunDrafts((s) => s.patch)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const runRequest = useUi((s) => s.runRequest)
  const clearRunRequest = useUi((s) => s.clearRunRequest)
  const [starting, setStarting] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const defaultRunId = useDefaultRunId(factory.id)
  const shownRunId = runId ?? defaultRunId

  const effective = providers.find((p) => p.id === (draft.choice.providerId ?? factory.providerId ?? settings?.defaultProviderId))
  const unusable = effective !== undefined && !isProviderUsable(effective)

  const start = async (): Promise<void> => {
    if (draft.input.trim() === '') {
      inputRef.current?.focus()
      toast.info('Write a task first', 'Describe what this run should do.')
      return
    }
    const uses = missingFolderUses(factory)
    if (folderBlocksRun(uses)) {
      const stop = uses.find((use) => use.needs.includes('files') || use.needs.includes('command'))
      const ok = await confirm({
        title: 'Run without a project folder?',
        message: `This factory has no project folder, so the run will stop when it reaches “${stop?.title ?? 'a step that needs it'}”. Choose a folder first, or run anyway.`,
        confirmLabel: 'Run anyway'
      })
      if (!ok) return
    }
    setStarting(true)
    try {
      const { runId: id } = await api.runs.start({
        factoryId: factory.id,
        input: draft.input,
        providerId: draft.choice.providerId,
        model: draft.choice.model
      })
      navigate({ page: 'factory', id: factory.id, tab: 'run', runId: id })
    } catch (error) {
      toast.error('Could not start the run', errorMessage(error))
    } finally {
      setStarting(false)
    }
  }

  // Ctrl/Cmd+Enter pressed outside the task box.
  useEffect(() => {
    // Read the store directly so a remounted effect (StrictMode) cannot start the run twice.
    if (useUi.getState().runRequest?.factoryId !== factory.id) return
    clearRunRequest()
    void start()
    // `start` reads the draft of this render, which is current whenever a request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runRequest])

  useEffect(() => {
    if (!runId) inputRef.current?.focus()
  }, [runId])

  return (
    <div className="tab-scroll">
      <div className="run-tab">
        <section className="card run-form" aria-label="New run">
          <MissingFolderNotice factory={factory} onProjectPath={onProjectPath} />
          <label className="field__label" htmlFor="run-task">Task</label>
          <textarea
            id="run-task"
            ref={inputRef}
            data-run-input
            className="input run-form__input"
            rows={5}
            placeholder={factory.inputHint || 'Describe the task…'}
            value={draft.input}
            onChange={(e) => patch(factory.id, { input: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void start()
              }
            }}
          />
          <div className="run-form__footer">
            <details className="run-form__options">
              <summary>Provider for this run</summary>
              <ProviderModelPicker
                compact
                inheritLabel={`Factory default${factory.providerId ? '' : ' / app default'}`}
                fallbackProviderId={factory.providerId}
                value={draft.choice}
                onChange={(choice) => patch(factory.id, { choice })}
              />
            </details>
            <Button variant="primary" icon="play" loading={starting} onClick={() => void start()} shortcut="mod+enter">
              Run
            </Button>
          </div>
          {unusable ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                {effective?.name} is not ready (
                {!effective?.enabled ? 'disabled' : effective.kind === 'cli' ? 'no command set' : 'no API key stored'}). The run will fail until it is configured.{' '}
                <button type="button" className="link-button" onClick={() => navigate({ page: 'settings' })}>Open settings</button>
              </div>
            </div>
          ) : null}
        </section>

        {shownRunId ? (
          <RunConsole key={shownRunId} runId={shownRunId} origin="factory" />
        ) : (
          <EmptyState icon="play" title="No runs yet" description="Write a task above and press Run. Output streams in here, step by step." />
        )}
      </div>
    </div>
  )
}
