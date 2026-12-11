import { useState } from 'react'
import type { ContextConfig, TreeScope } from '@shared/domain'
import { api } from '@/api'
import { Button, IconButton } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { Tooltip } from '@/components/Tooltip'
import { formatBytes } from '@/lib/format'
import { useAsync, useDebounced } from '@/lib/hooks'
import { highlightParts, isGlobQuery, stopIgnoring } from '@/lib/projectFiles'
import { FileTree } from './FileTree'

interface Props {
  projectPath: string
  context: ContextConfig
  /** Bumped by the parent to re-read the folder (refresh button, window focus, after a pull). */
  revision: number
  onRefresh(): void
  onToggleInclude(path: string): void
  onChange(patch: Partial<ContextConfig>): void
}

/** The "Project files" card body: refresh, search across the whole folder, and the include tree. */
export function ProjectFiles({ projectPath, context, revision, onRefresh, onToggleInclude, onChange }: Props) {
  const [query, setQuery] = useState('')
  const [showIgnored, setShowIgnored] = useState(false)
  const text = useDebounced(query.trim(), 200)
  const scope: TreeScope = { exclude: context.exclude, disabledDefaults: context.disabledDefaults }

  return (
    <div className="project-files">
      <Toolbar className="project-files__toolbar">
        <SearchInput className="project-files__search" aria-label="Search project files" placeholder="Search by name, path or glob (*.ts)" value={query} onChange={setQuery} spellCheck={false} />
        <IconButton icon="refresh" label="Refresh project files" size="sm" onClick={onRefresh} />
      </Toolbar>
      {text ? (
        <SearchResults projectPath={projectPath} query={text} scope={scope} include={context.include} revision={revision} onToggle={onToggleInclude} />
      ) : (
        <>
          <Checkbox className="project-files__ignored" checked={showIgnored} onChange={setShowIgnored} label="Show ignored files and folders" />
          <div className="context__tree">
            <FileTree
              projectPath={projectPath}
              include={context.include}
              scope={scope}
              revision={revision}
              showIgnored={showIgnored}
              onToggle={onToggleInclude}
              onStopIgnoring={(pattern) => onChange(stopIgnoring(context, pattern))}
            />
          </div>
        </>
      )}
    </div>
  )
}

interface ResultsProps {
  projectPath: string
  query: string
  scope: TreeScope
  include: readonly string[]
  revision: number
  onToggle(path: string): void
}

function SearchResults({ projectPath, query, scope, include, revision, onToggle }: ResultsProps) {
  const scopeKey = JSON.stringify(scope)
  const { data, error, loading, reload } = useAsync(() => api.project.search(projectPath, query, scope), [projectPath, query, scopeKey, revision])

  // A failed re-run keeps the results already shown and says so; only a first search that failed has nothing to show.
  if (error && !data) return <ErrorState compact title="Search failed" message={error} onRetry={reload} />
  if (!data) return <SkeletonBlock rows={4} label="Searching" />
  const glob = isGlobQuery(query)
  return (
    <div className="search-results" aria-busy={loading}>
      {error ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">Could not refresh the search: {error}. These results may be out of date.</div>
          <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Retry</Button>
        </div>
      ) : null}
      <Toolbar
        className="search-results__head"
        label="Search results"
        end={
          glob ? (
            <Button variant="link" disabled={include.includes(query)} onClick={() => onToggle(query)}>
              {include.includes(query) ? 'Pattern is in the include list' : 'Add as include pattern'}
            </Button>
          ) : undefined
        }
      >
        <ResultCount count={data.matches.length} noun="match" plural="matches" />
        {data.truncated ? <span className="faint">Showing the first ones; narrow the search.</span> : null}
      </Toolbar>
      {data.matches.length === 0 ? (
        <EmptyState compact icon="search" title="No files match" description="Ignored files and folders are not searched. Switch a default off to find them." />
      ) : (
        <ul className="tree" role="list" aria-label="Search results">
          {data.matches.map((match) => {
            const selected = include.includes(match.path)
            return (
              <li key={match.path}>
                <div className="tree__row">
                  <Tooltip label={selected ? 'Remove from context' : 'Add to context'} side="right">
                    <Checkbox checked={selected} aria-label={`Include ${match.path}`} onChange={() => onToggle(match.path)} />
                  </Tooltip>
                  <Icon name={match.type === 'dir' ? 'folder' : 'file'} size={14} />
                  <span className="tree__name truncate" title={match.path}>
                    {highlightParts(match.path, query).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
                  </span>
                  {match.type === 'file' && match.size !== undefined ? <span className="tree__size">{formatBytes(match.size)}</span> : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
