/**
 * What the "open the other app" button does, apart from how it looks (ADR-0111). Zod-free and browser-safe, so both renderers
 * import it and one test covers the behaviour for the two buttons.
 */
import type { SiblingApp } from './domain'

/** The part of the app API the button uses (both apps' `app` namespace has it). */
export interface SiblingApi {
  sibling(): Promise<SiblingApp>
  openSibling(): Promise<void>
  openSiblingDownload(): Promise<void>
}

/** Where the button is: resting, waiting for the other app to come up, just done, or told something is wrong. */
export type SiblingPhase =
  | { kind: 'idle' }
  | { kind: 'opening' }
  | { kind: 'opened' }
  /** `missing`: the other app is not installed, so the message offers the download page instead of "try again". */
  | { kind: 'problem'; missing: boolean; message: string }

/** The name for a label: `Forgeloop Autopilot` is "Autopilot" next to the word Forgeloop on the window's own title. */
export function siblingShortName(name: string): string {
  return name.replace(/^Forgeloop\s+/, '') || name
}

/** The fixed text shown when the other app is not installed. The download page itself is chosen by the app, never by the window. */
export function missingMessage(name: string): string {
  return `${name} isn't installed on this computer. It is a separate download.`
}

/** How long the "opening" state shows at least, so a fast answer still reads as an action and the animation can finish a turn. */
export const SIBLING_MIN_OPENING_MS = 600
/** How long "opened" stays before the button rests again. */
export const SIBLING_OPENED_MS = 1400

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * One press: ask the app to open the other one and say how it went. The window sends nothing but the request; whether the other
 * app exists, where it is and how it starts are all the main process's. A refusal becomes a message, never a thrown error.
 */
export async function pressSibling(api: SiblingApi, current: SiblingApp, minMs: number = SIBLING_MIN_OPENING_MS): Promise<SiblingPhase> {
  if (!current.installed) return { kind: 'problem', missing: true, message: missingMessage(current.name) }
  const started = Date.now()
  let outcome: SiblingPhase = { kind: 'opened' }
  try {
    await api.openSibling()
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : `${current.name} could not be started.`
    outcome = { kind: 'problem', missing: false, message }
  }
  const left = minMs - (Date.now() - started)
  if (left > 0) await wait(left)
  return outcome
}

/** The browser preview has no second app: `?sibling=missing` shows the "not installed" state and `?sibling=fails` a launch that fails. */
export function siblingPreviewFlag(search: string, flag: 'missing' | 'fails'): boolean {
  return new RegExp(`[?&]sibling=${flag}(?:&|$)`).test(search)
}

/** What the button says, for the eye (`label`), for a screen reader (`aria`) and for the live region (`announce`). One place, so the two apps' buttons never drift. */
export function siblingLabels(app: SiblingApp, phase: SiblingPhase): { short: string; label: string; aria: string; announce: string } {
  const short = siblingShortName(app.name)
  const label = !app.installed ? `Get ${short}` : phase.kind === 'opening' ? 'Opening…' : phase.kind === 'opened' ? 'Opened' : `Open ${short}`
  const announce = phase.kind === 'opening' ? `Opening ${app.name}` : phase.kind === 'opened' ? `${app.name} opened` : ''
  return { short, label, aria: app.installed ? `Open ${app.name}` : `${app.name} is not installed`, announce }
}

/** Width of the notice that explains a problem next to the button. */
export const SIBLING_NOTICE_WIDTH = 264

/** Where the notice goes: under the button, kept inside the window. `align` says which edge of the button it lines up with. */
export function siblingNoticeBox(rect: { left: number; right: number; bottom: number }, windowWidth: number, align: 'left' | 'right'): { top: number; left: number } {
  const wanted = align === 'left' ? rect.left : rect.right - SIBLING_NOTICE_WIDTH
  return { top: rect.bottom + 8, left: Math.max(8, Math.min(wanted, windowWidth - SIBLING_NOTICE_WIDTH - 8)) }
}

/**
 * The notice closes on Escape and on a press outside it and its button. Returns the function that stops listening, so it can be
 * the cleanup of an effect in either renderer.
 */
export function watchNoticeDismiss(panel: () => HTMLElement | null, anchor: () => HTMLElement | null, onDismiss: () => void): () => void {
  panel()?.querySelector<HTMLElement>('button')?.focus()
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') onDismiss()
  }
  const onDown = (event: MouseEvent): void => {
    const target = event.target as Node
    if (!panel()?.contains(target) && !anchor()?.contains(target)) onDismiss()
  }
  window.addEventListener('keydown', onKey)
  window.addEventListener('mousedown', onDown)
  return () => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('mousedown', onDown)
  }
}

/**
 * The other app as the browser preview and the tests' mocks answer for it: installed unless `?sibling=missing`, a launch that fails
 * with `?sibling=fails`, and a short wait so the "opening" state can be seen.
 */
export function previewSibling(name: string, search: () => string): SiblingApi {
  const pause = (ms: number): Promise<void> => new Promise((resolve) => globalThis.setTimeout(resolve, ms))
  return {
    sibling: async () => ({ name, installed: !siblingPreviewFlag(search(), 'missing') }),
    async openSibling() {
      await pause(900)
      if (siblingPreviewFlag(search(), 'fails')) throw new Error(`${name} could not be started. (preview)`)
      if (siblingPreviewFlag(search(), 'missing')) throw new Error('The other app is not installed on this computer.')
    },
    openSiblingDownload: async () => undefined
  }
}
