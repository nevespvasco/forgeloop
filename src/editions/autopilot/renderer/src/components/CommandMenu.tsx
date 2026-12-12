import { useEffect, useMemo, useState } from 'react'
import { CommandMenu as KitCommandMenu, type CommandMenuGroup } from '@nevespvasco/dark-ui-kit'
import type { WorkBoard } from '@autopilot/shared/api'
import { CircleAlert, CircleCheck, CircleDot, CirclePause, FolderGit2, Gauge, ListChecks, Settings as SettingsIcon, OctagonPause } from 'lucide-react'
import { commandEntries, rankCommands, type CommandEntry, type CommandTarget } from '../lib/command-menu'

export const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
export const OPEN_KEYS = IS_MAC ? '⌘K' : 'Ctrl+K'

const iconClass = 'size-4 stroke-[1.5]'

function iconOf(entry: CommandEntry) {
  const t = entry.target
  if (t.kind === 'pause') return <OctagonPause className={iconClass} aria-hidden="true" />
  if (t.kind === 'project') return <FolderGit2 className={iconClass} aria-hidden="true" />
  if (t.kind === 'view') {
    const Icon = { work: ListChecks, projects: FolderGit2, usage: Gauge, settings: SettingsIcon }[t.view]
    return <Icon className={iconClass} aria-hidden="true" />
  }
  if (entry.phase === 'blocked') return <CircleAlert className={iconClass} aria-hidden="true" />
  if (entry.phase === 'paused') return <CirclePause className={iconClass} aria-hidden="true" />
  if (entry.phase === 'merged' || entry.phase === 'promoted') return <CircleCheck className={iconClass} aria-hidden="true" />
  return <CircleDot className={iconClass} aria-hidden="true" />
}

/** Ctrl/⌘+K opens and closes the menu anywhere in the window. */
export function useCommandMenuHotkey(toggle: () => void): void {
  useEffect(() => {
    const on = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey) return
      if (!(IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [toggle])
}

/** The command menu: one search over tasks, projects and screens. The kit draws it; `rankCommands` decides what is in it. */
export function CommandMenu({ open, onOpenChange, board, onChoose }: {
  open: boolean
  onOpenChange(open: boolean): void
  board: WorkBoard | undefined
  onChoose(target: CommandTarget): void
}) {
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  const entries = useMemo(() => commandEntries(board), [board])
  const groups = useMemo<CommandMenuGroup[]>(() => {
    const ranked = rankCommands(entries, query)
    // In the order `rankCommands` put them: the group with the best match first.
    const order = [...new Set(ranked.map((e) => e.group))]
    return order.map((group) => ({
      id: group,
      heading: group,
      items: ranked
        .filter((e) => e.group === group)
        .map((e) => ({
          id: e.id,
          label: e.label,
          ...(e.hint ? { hint: e.hint } : {}),
          icon: iconOf(e),
          // Run after the menu has released focus, so the screen it opens can take it.
          onSelect: () => void window.setTimeout(() => onChoose(e.target), 0)
        }))
    }))
  }, [entries, query, onChoose])

  return (
    <KitCommandMenu
      open={open}
      onOpenChange={onOpenChange}
      hotkey={false}
      shouldFilter={false}
      title="Command menu"
      groups={groups}
      placeholder="Search tasks, projects and screens…"
      emptyLabel={query.trim() ? `No matches for “${query}”` : board ? 'Nothing to show yet.' : 'Loading…'}
      footerHint="Tab jumps between sections"
      footerShortcut={null}
      onQueryChange={setQuery}
    />
  )
}
