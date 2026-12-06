import { useState } from 'react'
import type { ContextConfig } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { CopyButton } from '@/components/CopyButton'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Collapse } from '@/components/Collapse'
import { Icon } from '@/components/Icon'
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
  const [showFiles, setShowFiles] = useState(false)

  if (!projectPath) {
    return <EmptyState compact icon="folder" title="No project folder" description="Choose a folder to preview the context that factories will receive." />
  }
  if (error) return <ErrorState compact title="Could not build the context" message={error} onRetry={reload} />
  if (loading && !data) return <SkeletonBlock rows={6} label="Building context preview" />
  if (!data) return null

  const ratio = Math.min(1, data.bytes / context.maxBytes)
  const clipped = data.text.length > DISPLAY_LIMIT
  return (
    <div className="inspector" aria-busy={loading}>
      <div className="inspector__stats">
        <Badge icon="file">{pluralize(data.files.length, 'file')}</Badge>
        <Badge>{formatBytes(data.bytes)} of {formatBytes(context.maxBytes)}</Badge>
        <Badge>≈ {estimateTokens(data.text).toLocaleString()} tokens</Badge>
        {data.truncated ? <Badge tone="warning" icon="alert">Truncated</Badge> : null}
        <span className="spacer" />
        <CopyButton text={data.text} label="Copy context" />
      </div>
      <div
        className={`meter${ratio >= 1 ? ' meter--full' : ''}`}
        role="meter"
        aria-label="Context size"
        aria-valuemin={0}
        aria-valuemax={context.maxBytes}
        aria-valuenow={data.bytes}
      >
        <span style={{ width: `${ratio * 100}%` }} />
      </div>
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
      <div>
        <button type="button" className="link-button" aria-expanded={showFiles} onClick={() => setShowFiles((s) => !s)}>
          {showFiles ? 'Hide' : 'Show'} included files
        </button>
        <Collapse open={showFiles}>
          <ul className="inspector__files">
            {data.files.map((file) => <li key={file}><code>{file}</code></li>)}
          </ul>
        </Collapse>
      </div>
      <pre className="inspector__text" tabIndex={0} aria-label="Rendered context block">
        {data.text ? data.text.slice(0, DISPLAY_LIMIT) : 'The context block is empty.'}
      </pre>
      {clipped ? <p className="field__hint">Showing the first {DISPLAY_LIMIT.toLocaleString()} characters.</p> : null}
    </div>
  )
}
