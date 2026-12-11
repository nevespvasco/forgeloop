import type { ContextConfig } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { CopyButton } from '@/components/CopyButton'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatBytes, pluralize } from '@/lib/format'
import { useAsync, useDebounced } from '@/lib/hooks'
import { estimateTokens } from '@shared/domain-helpers'

const DISPLAY_LIMIT = 200_000

interface Props {
  projectPath: string | undefined
  context: ContextConfig
  /** Bumped to rebuild the preview from disk. */
  revision?: number
}

/** Shows the exact `{{files}}` block the engine would inject. */
export function ContextInspector({ projectPath, context, revision = 0 }: Props) {
  const key = useDebounced(JSON.stringify([projectPath, context, revision]), 500)
  const { data, error, loading, reload } = useAsync(async () => {
    if (!projectPath) return null
    return api.project.previewContext(projectPath, context)
    // The debounced key is the real dependency; `context` is read through the closure of the latest render.
  }, [key])

  if (!projectPath) {
    return <EmptyState compact icon="folder" title="No project folder" description="Choose a folder to preview the context that factories will receive." />
  }
  if (error && !data) return <ErrorState compact title="Could not build the context" message={error} onRetry={reload} />
  if (loading && !data) return <SkeletonBlock rows={6} label="Building context preview" />
  if (!data) return null

  const ratio = Math.min(1, data.bytes / context.maxBytes)
  const clipped = data.text.length > DISPLAY_LIMIT
  return (
    <div className="inspector" aria-busy={loading}>
      <div className="inspector__stats">
        <MetaRow
          tone="muted"
          items={[
            pluralize(data.files.length, 'file'),
            `${formatBytes(data.bytes)} of ${formatBytes(context.maxBytes)}`,
            `≈ ${estimateTokens(data.text).toLocaleString()} tokens`,
            data.truncated ? <Badge key="truncated" tone="warning" icon="alert">Truncated</Badge> : null
          ]}
        />
        <span className="spacer" />
        {clipped ? <CopyButton text={data.text} label="Copy context" /> : null}
      </div>
      <Meter label="Context size" ratio={ratio} valueText={`${formatBytes(data.bytes)} of ${formatBytes(context.maxBytes)}`} />
      {error ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">Could not rebuild the preview: {error}. What follows may be out of date.</div>
          <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Retry</Button>
        </div>
      ) : null}
      {data.sensitive?.length ? (
        <div className="callout callout--warning" role="alert">
          <Icon name="lock" size={16} />
          <div className="callout__body">
            <div className="callout__title">Credentials may be sent to the model</div>
            These included files look like they hold secrets: <code>{data.sensitive.join(' ')}</code>. Remove them from the include list, or ignore them again.
          </div>
        </div>
      ) : null}
      {data.truncated ? (
        <div className="callout callout--warning">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            The context hit the size limit, so some files are cut off or missing. Raise the limit, narrow the include list or add excludes.
          </div>
        </div>
      ) : null}
      <Disclosure label="Included files">
        {data.files.length === 0 ? (
          <EmptyState inline title="No files included." />
        ) : (
          <ul className="inspector__files" aria-label="Included files">
            {data.files.map((file) => <li key={file}><code>{file}</code></li>)}
          </ul>
        )}
      </Disclosure>
      <CodeBlock label="Context block" maxHeight="lg" copy={!clipped} empty="The context block is empty.">
        {data.text.slice(0, DISPLAY_LIMIT)}
      </CodeBlock>
      {clipped ? <p className="field__hint">Showing the first {DISPLAY_LIMIT.toLocaleString()} characters.</p> : null}
    </div>
  )
}
