import { defuseTemplates, scrubSecrets, stripAnsi } from './integrations/ci-logs'
import { looksLikeFailure } from './prompt-output'

/**
 * What a failed command suite says in a verification round (ADR-0169). The verdict is still the engine's exit line and nothing else;
 * this only adds, for the person, which step failed and the line that says why. That line is the command's own output, so it is hostile:
 * colours and control characters go, secrets are masked, `{{` is opened, and it is capped. It is never a command and never a template.
 */

/** How far above the exit line the reason is looked for. */
const TAIL_LINES = 60
export const MAX_TAIL_CHARS = 300

/** A program that could not bind or reach the address it listens on. Linear: alternatives of fixed words, one bounded number. */
const ADDRESS_IN_USE = /\bEADDRINUSE\b|address already in use|is already used|port \d{1,5} is (?:already )?in use/i

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g
/** The engine's own last line, and what a runner prints for a CI service rather than for a reader. */
const NOISE = /^(?:exit code: |timed out after |device: |::[a-z-]+[ :])/i

const inert = (line: string): string => defuseTemplates(scrubSecrets(stripAnsi(line))).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TAIL_CHARS)

export interface CommandFailure {
  /** One sentence for the round's findings. */
  finding: string
  /** The command could not start because an address it needs was taken: the machine's state, which no change to the code frees. */
  addressInUse: boolean
}

/** The line that says why: the last one that reads like an error, else the last one the command printed. Empty when it printed nothing. */
export function commandFailureTail(output: string): string {
  const lines = output.replace(/\r\n?/g, '\n').split('\n').slice(-TAIL_LINES).map(inert).filter((line) => line && !NOISE.test(line))
  return [...lines].reverse().find((line) => ADDRESS_IN_USE.test(line)) ?? [...lines].reverse().find(looksLikeFailure) ?? lines[lines.length - 1] ?? ''
}

export function commandFailure(title: string, output: string): CommandFailure {
  const last = output.trimEnd().split('\n').pop()?.trim() ?? ''
  const code = /^exit code: (-?\d+)$/i.exec(last)
  const how = code ? `exited with code ${code[1]}` : /^timed out after \d+s$/i.test(last) ? last : 'did not finish'
  const tail = commandFailureTail(output)
  const addressInUse = ADDRESS_IN_USE.test(tail)
  const name = inert(title).slice(0, 80) || 'A check'
  const said = tail ? ` Last output: ${tail}` : ''
  return {
    finding: addressInUse ? `${name}: the command could not start because an address it needs is already in use on this machine.${said}` : `${name}: the command ${how}.${said}`,
    addressInUse
  }
}
