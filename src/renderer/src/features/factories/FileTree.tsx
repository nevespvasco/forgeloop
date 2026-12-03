import { useState, type ReactElement } from 'react'
import type { TreeNode } from '@shared/domain'
import { api } from '@/api'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatBytes } from '@/lib/format'
import { useAsync } from '@/lib/hooks'

interface Props {
  projectPath: string
  include: readonly string[]
  /** The factory's switched-off defaults, so the tree shows what its context can see. */
  disabledDefaults?: readonly string[]
  onToggle(path: string): void
}

/** Whether a folder pattern such as `src` already pulls in `src/lib/a.ts`. */
function coveredByAncestor(path: string, include: readonly string[]): boolean {
  return include.some((pattern) => !/[*?]/.test(pattern) && pattern !== path && path.startsWith(`${pattern.replace(/\/$/, '')}/`))
}

export function FileTree({ projectPath, include, disabledDefaults, onToggle }: Props) {
  const scopeKey = JSON.stringify(disabledDefaults ?? [])
  const { data: root, error, loading, reload } = useAsync(() => api.project.tree(projectPath, 4, { disabledDefaults: disabledDefaults ? [...disabledDefaults] : undefined }), [projectPath, scopeKey])
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())

  const toggleOpen = (path: string): void =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  if (loading && !root) return <SkeletonBlock rows={8} label="Loading file tree" />
  if (error) return <ErrorState compact title="Could not read the folder" message={error} onRetry={reload} />
  if (!root?.children?.length) return <EmptyState compact icon="folder" title="Folder is empty" description="Nothing to include here." />

  const renderNode = (node: TreeNode, depth: number): ReactElement => {
    const isDir = node.type === 'dir'
    const selected = include.includes(node.path)
    const inherited = !selected && coveredByAncestor(node.path, include)
    const expanded = open.has(node.path)
    return (
      <li key={node.path} role="treeitem" aria-expanded={isDir ? expanded : undefined} aria-selected={selected}>
        <div className="tree__row" style={{ paddingLeft: `${depth * 1}rem` }}>
          {isDir ? (
            <button type="button" className="tree__chevron" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.name}`} onClick={() => toggleOpen(node.path)}>
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
            </button>
          ) : (
            <span className="tree__chevron" />
          )}
          <button
            type="button"
            role="checkbox"
            aria-checked={selected ? true : inherited ? 'mixed' : false}
            className={`tree__check${selected ? ' is-on' : inherited ? ' is-inherited' : ''}`}
            title={inherited ? 'Included through a parent folder' : selected ? 'Remove from context' : 'Add to context'}
            aria-label={`Include ${node.path}`}
            onClick={() => onToggle(node.path)}
          >
            {selected ? <Icon name="check" size={12} /> : inherited ? <span className="tree__dash" /> : null}
          </button>
          <Icon name={isDir ? 'folder' : 'file'} size={14} />
          <span className="tree__name truncate">{node.name}</span>
          {!isDir && node.size !== undefined ? <span className="tree__size">{formatBytes(node.size)}</span> : null}
        </div>
        {isDir && expanded && node.children?.length ? <ul role="group">{node.children.map((c) => renderNode(c, depth + 1))}</ul> : null}
      </li>
    )
  }

  return (
    <ul className="tree" role="tree" aria-label="Project files">
      {root.children.map((child) => renderNode(child, 0))}
    </ul>
  )
}
