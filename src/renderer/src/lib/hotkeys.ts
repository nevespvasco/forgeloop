import { isMac } from './platform'

/** True when the event target is somewhere the user is typing text. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (target as HTMLInputElement).type
  return !['checkbox', 'radio', 'button', 'range', 'submit'].includes(type)
}

/**
 * Matches `mod+k`, `alt+arrowup`, `?` … against a keyboard event. `mod` is Cmd on macOS, Ctrl elsewhere.
 * Shift is only enforced for letter keys; symbols such as `?` already encode it in `event.key`.
 */
export function matchShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut.toLowerCase().split('+')
  const key = parts[parts.length - 1] ?? ''
  const wantsMod = parts.includes('mod')
  const hasMod = isMac ? event.metaKey : event.ctrlKey
  const strayMod = isMac ? event.ctrlKey : event.metaKey
  if (wantsMod !== hasMod || strayMod) return false
  if (parts.includes('alt') !== event.altKey) return false
  const eventKey = event.key.toLowerCase()
  if (eventKey !== key) return false
  if (/^[a-z]$/.test(key) && parts.includes('shift') !== event.shiftKey) return false
  return true
}

export interface RunShortcutContext {
  /** The key was pressed while typing in a text field (the field handles it itself). */
  typing: boolean
  /** Focus is on a button or link, which the user is about to press. */
  onControl: boolean
  /** Focus is inside an approval panel, where the same key means approve. */
  inApproval: boolean
  /** The run on screen is running or waiting for you, so a second run would be a duplicate. */
  runBusy: boolean
}

/** Whether Ctrl/Cmd+Enter on the page (not in a text field) should start the open factory's run. */
export function shortcutMayStartRun(context: RunShortcutContext): boolean {
  return !context.typing && !context.onControl && !context.inApproval && !context.runBusy
}
