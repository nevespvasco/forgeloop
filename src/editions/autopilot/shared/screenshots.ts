import { trimChars } from '../../../shared/paths'

/**
 * Screenshots in a pull request's description (ADR-0094). GitHub has no token API for the uploads a person makes by dragging a picture
 * into the description, so the app commits the PNGs to a branch that holds only pictures (`autopilot/screenshots`, never merged) and
 * links them by commit. Every part of a link is checked here; nothing a model wrote ends up in one.
 */

export const SCREENSHOT_BRANCH = 'autopilot/screenshots'
export const MAX_SHOTS = 6
export const MAX_SHOT_BYTES = 5 * 1024 * 1024
const START = '<!-- forgeloop-autopilot:screenshots -->'
const END = '<!-- /forgeloop-autopilot:screenshots -->'

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const SHA = /^[0-9a-f]{40}$/
const HOST = /^[a-z0-9.-]{1,200}$/
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
export const isPng = (data: Uint8Array): boolean => data.length > 8 && PNG_SIGNATURE.every((b, i) => data[i] === b)

/** A stored screenshot name (`verify#1-ui-run-1.png`) as a plain file name for the branch. */
export function shotFileName(name: string): string | undefined {
  const base = trimChars(trimChars(name.replace(/\.png$/i, '').replace(/[^A-Za-z0-9_.-]+/g, '-'), '-.', 'start'), '-', 'end').slice(0, 80)
  return base && SEGMENT.test(`${base}.png`) ? `${base}.png` : undefined
}

/** The folder of one run's pictures on the screenshots branch: `<task>/<run>`. */
export function shotFolder(taskId: string, runId: string): string | undefined {
  return SEGMENT.test(taskId) && SEGMENT.test(runId) ? `${taskId}/${runId}` : undefined
}

export interface ShotLink {
  name: string
  url: string
}

/** `https://<host>/<repo>/blob/<sha>/<path>?raw=true`: GitHub shows the picture inline, private repositories included, to whoever can see the repository. */
export function shotLink(host: string, repo: string, sha: string, path: string): string | undefined {
  if (!HOST.test(host) || !REPO.test(repo) || !SHA.test(sha)) return undefined
  const parts = path.split('/')
  if (parts.length < 2 || !parts.every((p) => SEGMENT.test(p))) return undefined
  return `https://${host}/${repo}/blob/${sha}/${parts.map(encodeURIComponent).join('/')}?raw=true`
}

/** The description with its screenshots section put in, or replaced: exactly one section, the rest untouched. */
export function withScreenshots(body: string, links: readonly ShotLink[], runLabel: string): string {
  const cleaned = removeSection(body).trimEnd()
  if (links.length === 0) return cleaned
  const label = runLabel.replace(/[^A-Za-z0-9 _#.-]/g, '').slice(0, 80)
  const lines = [
    START,
    '### Screenshots',
    `<sub>Taken by Forgeloop Autopilot while it verified this change${label ? ` (${label})` : ''}.</sub>`,
    '',
    ...links.map((l) => `![${l.name.replace(/[^A-Za-z0-9 _.-]/g, '')}](${l.url})`),
    END
  ]
  return `${cleaned}${cleaned ? '\n\n' : ''}${lines.join('\n')}\n`
}

function removeSection(body: string): string {
  const start = body.indexOf(START)
  if (start < 0) return body
  const end = body.indexOf(END, start)
  return end < 0 ? body.slice(0, start) : body.slice(0, start) + body.slice(end + END.length)
}
