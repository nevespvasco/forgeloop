import { useState } from 'react'
import type { ContextConfig, TreeScope } from '@shared/domain'
import { api } from '@/api'
import { IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatBytes, pluralize } from '@/lib/format'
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
      <div className="project-files__toolbar">
        <div className="project-files__search">
          <Icon name="search" size={14} />
          <input
            className="input"
            type="search"
            aria-label="Search project files"
            placeholder="Search by name, path or glob (*.ts)"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
        </div>
        <IconButton icon="refresh" label="Refresh project files" size="sm" onClick={onRefresh} />
      </div>
      {text ? (
        <SearchResults projectPath={projectPath} query={text} scope={scope} include={context.include} revision={revision} onToggle={onToggleInclude} />
      ) : (
        <>
          <label className="project-files__ignored">
            <input type="checkbox" checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} /> Show ignored files and folders
          </label>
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

  if (error) return <ErrorState compact title="Search failed" message={error} onRetry={reload} />
  if (!data) return <SkeletonBlock rows={4} label="Searching" />
  const glob = isGlobQuery(query)
  return (
    <div className="search-results" aria-busy={loading}>
      <div className="search-results__head" role="status">
        <span className="faint">{pluralize(data.matches.length, 'match', 'matches')}{data.truncated ? ' (showing the first ones; narrow the search)' : ''}</span>
        {glob ? (
          <button type="button" className="link-button" disabled={include.includes(query)} onClick={() => onToggle(query)}>
            {include.includes(query) ? 'Pattern is in the include list' : 'Add as include pattern'}
          </button>
        ) : null}
      </div>
      {data.matches.length === 0 ? (
        <EmptyState compact icon="search" title="No files match" description="Ignored files and folders are not searched. Switch a default off to find them." />
      ) : (
        <ul className="tree" role="list" aria-label="Search results">
          {data.matches.map((match) => {
            const selected = include.includes(match.path)
            return (
              <li key={match.path}>
                <div className="tree__row">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={selected}
                    className={`tree__check${selected ? ' is-on' : ''}`}
                    title={selected ? 'Remove from context' : 'Add to context'}
                    aria-label={`Include ${match.path}`}
                    onClick={() => onToggle(match.path)}
                  >
                    {selected ? <Icon name="check" size={12} /> : null}
                  </button>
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
