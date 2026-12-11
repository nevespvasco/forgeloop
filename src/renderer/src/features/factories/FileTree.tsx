import { useMemo, useState, type CSSProperties, type ReactElement } from 'react'
import type { TreeNode, TreeScope } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Collapse } from '@/components/Collapse'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tooltip } from '@/components/Tooltip'
import { formatBytes } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { countIgnored, withoutIgnored } from '@/lib/projectFiles'

interface Props {
  projectPath: string
  include: readonly string[]
  /** The factory's own ignore rules, so the tree marks what its context skips. */
  scope?: TreeScope
  /** Changes the tree is re-read on (refresh button, window focus). */
  revision?: number
  /** Whether entries the context ignores are listed (greyed) or hidden. */
  showIgnored?: boolean
  onToggle(path: string): void
  /** Lets an ignored entry in: `pattern` is what ignores it. */
  onStopIgnoring?(pattern: string): void
}

/** Whether a folder pattern such as `src` already pulls in `src/lib/a.ts`. */
function coveredByAncestor(path: string, include: readonly string[]): boolean {
  return include.some((pattern) => !/[*?]/.test(pattern) && pattern !== path && path.startsWith(`${pattern.replace(/\/$/, '')}/`))
}

export function FileTree({ projectPath, include, scope, revision = 0, showIgnored = false, onToggle, onStopIgnoring }: Props) {
  const scopeKey = JSON.stringify(scope ?? {})
  const { data: root, error, loading, reload } = useAsync(() => api.project.tree(projectPath, 4, scope), [projectPath, scopeKey, revision])
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const children = useMemo(() => (root?.children ? (showIgnored ? root.children : withoutIgnored(root.children)) : []), [root, showIgnored])
  const ignoredCount = useMemo(() => countIgnored(root?.children ?? []), [root])

  const toggleOpen = (path: string): void =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  if (loading && !root) return <SkeletonBlock rows={8} label="Loading file tree" />
  // A failed re-read keeps the tree that was already on screen and says so; only a first read that failed has nothing to show.
  if (error && !root) return <ErrorState compact title="Could not read the folder" message={error} onRetry={reload} />
  if (!root?.children?.length) return <EmptyState compact icon="folder" title="Folder is empty" description="Nothing to include here." />
  if (children.length === 0)
    return <EmptyState compact icon="folder" title="Everything here is ignored" description={`${ignoredCount} entries are ignored. Show them to let one in.`} />

  const renderNode = (node: TreeNode, depth: number): ReactElement => {
    const isDir = node.type === 'dir'
    const ignored = node.ignoredBy !== undefined
    const selected = include.includes(node.path)
    const inherited = !selected && coveredByAncestor(node.path, include)
    const expanded = open.has(node.path)
    // A folder at the depth limit comes without its children: it has nothing to expand to, so it gets a note instead of a chevron.
    const hasChildren = (node.children?.length ?? 0) > 0
    const beyondLimit = isDir && !ignored && node.children === undefined
    return (
      <li key={node.path} role="treeitem" aria-expanded={isDir && !ignored ? expanded : undefined} aria-selected={selected} aria-disabled={ignored || undefined}>
        <div className={`tree__row${ignored ? ' tree__row--ignored' : ''}`} style={{ '--depth': depth } as CSSProperties}>
          {isDir && !ignored && hasChildren ? (
            <button type="button" className="tree__chevron" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.name}`} onClick={() => toggleOpen(node.path)}>
              <Icon name="chevronRight" size={14} className={`chevron-turn${expanded ? ' is-open' : ''}`} />
            </button>
          ) : (
            <span className="tree__chevron" />
          )}
          <Tooltip label={ignored ? `Ignored by ${node.ignoredBy}` : inherited ? 'Included through a parent folder' : selected ? 'Remove from context' : 'Add to context'} side="right">
            <Checkbox
              checked={selected}
              mixed={inherited}
              aria-label={`Include ${node.path}`}
              disabled={ignored && !selected}
              onChange={() => onToggle(node.path)}
            />
          </Tooltip>
          <Icon name={isDir ? 'folder' : 'file'} size={14} />
          <span className="tree__name truncate">{node.name}</span>
          {ignored ? (
            <>
              <code className="tree__rule" title={`Ignored by ${node.ignoredBy}`}>{node.ignoredBy}</code>
              {onStopIgnoring ? (
                <Button variant="link" className="tree__stop" aria-label={`Stop ignoring ${node.path}`} onClick={() => onStopIgnoring(node.ignoredBy as string)}>
                  Stop ignoring
                </Button>
              ) : null}
            </>
          ) : beyondLimit ? (
            <span className="tree__size">Deeper levels are not listed</span>
          ) : !isDir && node.size !== undefined ? (
            <span className="tree__size">{formatBytes(node.size)}</span>
          ) : null}
        </div>
        {isDir && !ignored && node.children?.length ? <Collapse open={expanded}><ul role="group">{node.children.map((c) => renderNode(c, depth + 1))}</ul></Collapse> : null}
      </li>
    )
  }

  return (
    <>
      {error ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">Could not refresh the folder: {error}. What follows may be out of date.</div>
          <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Retry</Button>
        </div>
      ) : null}
      <ul className="tree" role="tree" aria-label="Project files">
        {children.map((child) => renderNode(child, 0))}
      </ul>
    </>
  )
}
