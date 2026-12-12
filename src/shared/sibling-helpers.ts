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
