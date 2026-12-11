import { useEffect, useMemo, useState } from 'react'
import { CommandMenu, type CommandMenuGroup } from '@nevespvasco/dark-ui-kit'
import { api } from '@/api'
import { Icon } from '@/components/Icon'
import { excerpt, formatCost, formatRelative } from '@/lib/format'
import { shortcutParts } from '@/lib/platform'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useUi } from '@/state/ui'
import { scoreMatch, useContextCommands, useStaticCommands, type PaletteGroup, type PaletteItem } from './commands'

const GROUP_ORDER: PaletteGroup[] = ['Here', 'Actions', 'Factories', 'Runs', 'Go to']

/**
 * The command palette: the kit's command menu draws it, this decides what is in it. The kit does not filter (`shouldFilter`
 * is off): results are ranked by `scoreMatch` here, from a pool that depends on the mode.
 */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  const mode = useUi((s) => s.paletteMode)
  const close = useUi((s) => s.closePalette)
  const allFactories = useCatalog((s) => s.factories.data)
  const factories = useMemo(() => allFactories.filter((f) => f.archivedAt === undefined), [allFactories])
  const staticCommands = useStaticCommands()
  const contextCommands = useContextCommands()
  const [query, setQuery] = useState('')
  const [recentRuns, setRecentRuns] = useState<PaletteItem[]>([])

  useEffect(() => {
    if (!open) return
    setQuery('')
    if (mode !== 'all') return
    let cancelled = false
    api.runs
      .list({ limit: 12 })
      .then((runs) => {
        if (cancelled) return
        setRecentRuns(
          runs.map((run) => ({
            id: `run-${run.id}`,
            title: `${run.factoryName}: ${excerpt(run.input, 60) || 'Untitled task'}`,
            group: 'Runs' as const,
            icon: run.status === 'failed' ? 'errorCircle' : run.status === 'succeeded' ? 'checkCircle' : 'clock',
            detail: [formatRelative(run.startedAt), formatCost(run.usage)].filter(Boolean).join(' · '),
            run: () => navigate({ page: 'history', runId: run.id })
          }))
        )
      })
      .catch(() => setRecentRuns([]))
    return () => {
      cancelled = true
    }
  }, [open, mode])

  const items = useMemo<PaletteItem[]>(() => {
    const factoryItems = factories.map<PaletteItem>((f) =>
      mode === 'run-factory'
        ? {
            id: `run-${f.id}`,
            title: `Run ${f.name}`,
            group: 'Factories',
            icon: 'play',
            detail: f.description,
            run: () => navigate({ page: 'factory', id: f.id, tab: 'task' })
          }
        : {
            id: `open-${f.id}`,
            title: `Open ${f.name}`,
            group: 'Factories',
            icon: 'layers',
            detail: f.description,
            keywords: 'factory workflow',
            run: () => navigate({ page: 'factory', id: f.id, tab: 'task' })
          }
    )
    const pool = mode === 'run-factory' ? factoryItems : [...contextCommands, ...staticCommands, ...factoryItems, ...recentRuns]
    const scored = pool
      .map((item) => ({ item, score: query.trim() ? scoreMatch(query, `${item.title} ${item.keywords ?? ''} ${item.detail ?? ''}`) : 0 }))
      .filter((s) => s.score >= 0)
    scored.sort(
      (a, b) =>
        (query.trim() ? a.score - b.score : 0) ||
        GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group)
    )
    return scored.map((s) => s.item)
  }, [contextCommands, factories, mode, query, recentRuns, staticCommands])

  const groups = useMemo<CommandMenuGroup[]>(
    () =>
      GROUP_ORDER.map((group) => ({
        id: group,
        heading: group,
        items: items
          .filter((item) => item.group === group)
          .map((item) => ({
            id: item.id,
            label: item.title,
            ...(item.detail ? { hint: item.detail } : {}),
            icon: <Icon name={item.icon} />,
            ...(item.shortcut ? { shortcut: shortcutParts(item.shortcut) } : {}),
            // Run after the palette released focus, so a follow-up dialog can take it.
            onSelect: () => void window.setTimeout(item.run, 0)
          }))
      })).filter((group) => group.items.length > 0),
    [items]
  )

  const placeholder = mode === 'run-factory' ? 'Run which factory?' : 'Type a command, factory or page…'
  const emptyLabel = query.trim()
    ? `No matches for “${query}”`
    : mode === 'run-factory'
      ? 'No factories yet. Create one first (Ctrl/⌘+N).'
      : 'Nothing to show yet.'

  return (
    <CommandMenu
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
      hotkey={false}
      shouldFilter={false}
      title="Command palette"
      groups={groups}
      placeholder={placeholder}
      emptyLabel={emptyLabel}
      footerHint="Tab jumps between sections"
      footerShortcut={null}
      onQueryChange={setQuery}
    />
  )
}
