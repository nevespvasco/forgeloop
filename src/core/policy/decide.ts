/**
 * The autonomy policy's one decision function (ADR-0052). Pure: no I/O, no clock. Everything an agent, a gate or a
 * step asks for passes through here, and the answer carries the id of the rule that made it, for the audit trail.
 *
 * `inherit` is "the policy has no opinion": the caller keeps its configured behaviour (a step's own gate, a pull-request
 * step's approval). It is what keeps the `supervised` preset identical to the app before policies existed.
 */
import { forEachAskAbove } from '@shared/autonomy-helpers'
import type { AutonomyPolicy, CommandAccess } from '@shared/domain'

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other'

export type PolicyRequest =
  /** An agent's tool call. `text` is the command, URL or a short summary (untrusted). */
  | { kind: 'tool'; tool: string; toolKind: ToolKind; text: string }
  /** A file write the app is asked to make for an agent, as a project-relative path. */
  | { kind: 'fs.write'; path: string }
  /** A terminal command the app is asked to run for an agent. Argument vector, never shell text. */
  | { kind: 'terminal'; argv: readonly string[] }
  | { kind: 'gate'; gate: 'before' | 'after' }
  | { kind: 'pull-request' }
  | { kind: 'push' }
  /** A for-each step is about to start this many copies of its steps (ADR-0072). */
  | { kind: 'for-each'; count: number; concurrency: number }

export type Verdict = 'allow' | 'deny' | 'ask' | 'inherit'

export interface Decision {
  verdict: Verdict
  /** Stable id of the rule, e.g. `ask-first`. Never contains the request's text. */
  ruleId: string
}

export interface DecideContext {
  policy: AutonomyPolicy
  /** What the provider or factory allows besides editing (ADR-0034). Unset behaves as the `edits` level. */
  commandAccess?: CommandAccess | undefined
  /** A person is there to answer (a manual run). False for schedule and CI runs. */
  attended: boolean
  /** The run may edit the project at all (a project folder, and an attended run or an opt-in). */
  allowEdits: boolean
  /** "Always allow" answers given earlier in this run, as `allowKey(request)`. */
  allowAlways?: ReadonlySet<string>
  /** The kill switch is on: nothing is decided automatically. */
  paused?: boolean
  /** The policy's `gates.checks` ran and all passed. Undefined = not run (or none configured). */
  checksPassed?: boolean | undefined
}

/** Separators after which a shell starts another command. A request containing one is judged part by part. */
const SHELL_SEPARATORS = /&&|\|\||[;&|\n\r`]|\$\(|<\(|>\(/

/** Runs of blanks as one space, the way a shell reads them between words. Other control characters count as blanks too. */
// eslint-disable-next-line no-control-regex
const foldBlanks = (s: string): string => s.replace(/[\u0000-\u0020\u007f]+/g, ' ').trim()

/** Pieces of a shell line, each of which would run as a command of its own, with the blanks between its words folded. */
export function commandSegments(text: string): string[] {
  return text
    .split(SHELL_SEPARATORS)
    .map(foldBlanks)
    .filter(Boolean)
}

/** `npm test` matches `npm test` and `npm test --silent`, not `npm testing`. */
export function startsWithCommand(text: string, prefix: string): boolean {
  const t = text.trim()
  const p = prefix.trim()
  return p.length > 0 && (t === p || t.startsWith(`${p} `))
}

/** Any part of a shell line starts with one of the prefixes. A line continued with a backslash is read both joined and apart. */
function anySegmentMatches(text: string, prefixes: readonly string[]): boolean {
  return [...commandSegments(text), ...commandSegments(text.replace(/\\\r?\n/g, ''))].some((seg) => prefixes.some((p) => startsWithCommand(seg, p)))
}

/**
 * Every part of a shell line is covered by an allowed prefix. A line with redirection or a substitution never counts
 * as covered: `npm test > ~/.bashrc` is not `npm test`. Nor does one with a control character, which a shell does not read as a blank.
 */
function everySegmentAllowed(text: string, allowed: readonly string[]): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[<>]|\$\{|\$\(|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return false
  const segments = commandSegments(text)
  return segments.length > 0 && segments.every((seg) => allowed.some((p) => startsWithCommand(seg, p)))
}

/** A glob made of `*` (within a name), `**` (across folders) and literal characters; matched against a `/` path. */
export function matchesGlob(path: string, glob: string): boolean {
  const norm = path.replace(/\\/g, '/').replace(/^\.\//, '')
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`).test(norm)
}

/** The tools whose text decides: a command, or a tool nobody knows. The others are settled by what kind they are. */
export const judgedByText = (kind: ToolKind): boolean => kind === 'execute' || kind === 'other'

/** The key "always allow" stores and later asks are compared with. Tool and text, so one allowance never covers another command. */
export function allowKey(request: PolicyRequest): string | undefined {
  if (request.kind === 'tool') return `tool:${request.tool}:${request.text}`
  if (request.kind === 'terminal') return `terminal:${request.argv.join('\u0000')}`
  return undefined
}

function fromSetting(value: 'ask' | 'deny' | 'allow', ruleId: string): Decision {
  return { verdict: value, ruleId }
}

/** The answer before unattended runs are considered. */
function base(request: PolicyRequest, ctx: DecideContext): Decision {
  const { policy } = ctx
  const level = ctx.commandAccess?.level ?? 'edits'
  const allowedPrefixes = ctx.commandAccess?.allowed ?? []

  if (ctx.paused) return { verdict: 'ask', ruleId: 'kill-switch' }

  switch (request.kind) {
    case 'gate':
      if (policy.gates.steps === 'skip') return { verdict: 'allow', ruleId: 'gates.skip' }
      if (policy.gates.steps === 'auto-when-checks-pass')
        return ctx.checksPassed === true ? { verdict: 'allow', ruleId: 'gates.checks-passed' } : { verdict: 'ask', ruleId: 'gates.checks-not-passed' }
      return { verdict: 'inherit', ruleId: 'gates.as-configured' }
    case 'pull-request':
      if (policy.gates.pullRequest === 'off') return { verdict: 'allow', ruleId: 'pull-request.off' }
      if (policy.gates.pullRequest === 'auto-when-checks-pass')
        return ctx.checksPassed === true ? { verdict: 'allow', ruleId: 'pull-request.checks-passed' } : { verdict: 'ask', ruleId: 'pull-request.checks-not-passed' }
      return { verdict: 'inherit', ruleId: 'pull-request.always' }
    case 'for-each':
      return request.count <= forEachAskAbove(policy) ? { verdict: 'allow', ruleId: 'for-each.within-limit' } : { verdict: 'ask', ruleId: 'for-each.above-limit' }
    case 'push':
      return policy.gates.push === 'auto' ? { verdict: 'allow', ruleId: 'push.auto' } : { verdict: 'inherit', ruleId: 'push.ask' }
    case 'fs.write': {
      if (policy.files.protectedPaths.some((g) => matchesGlob(request.path, g))) return { verdict: 'ask', ruleId: 'files.protected-path' }
      return ctx.allowEdits ? { verdict: 'allow', ruleId: 'files.edits' } : { verdict: 'deny', ruleId: 'files.edits-off' }
    }
    case 'terminal':
    case 'tool': {
      const text = request.kind === 'terminal' ? request.argv.join(' ') : request.text
      const key = allowKey(request)
      // The ask-first list wins over everything below it, "always allow" included (ADR-0034).
      if ((request.kind === 'terminal' || judgedByText(request.toolKind)) && anySegmentMatches(text, policy.permissions.askFirst))
        return { verdict: 'ask', ruleId: 'ask-first' }
      if (key && ctx.allowAlways?.has(key)) return { verdict: 'allow', ruleId: 'allow-always' }
      if (request.kind === 'tool') {
        switch (request.toolKind) {
          case 'read':
          case 'search':
          case 'think':
          case 'switch_mode':
            return { verdict: 'allow', ruleId: 'read-only' }
          case 'edit':
          case 'delete':
          case 'move':
            return ctx.allowEdits ? { verdict: 'allow', ruleId: 'files.edits' } : { verdict: 'deny', ruleId: 'files.edits-off' }
          case 'fetch':
            return fromSetting(policy.permissions.network, 'network')
        }
      }
      // Commands: the access level decides, and `unmatched` only settles what the allowed list leaves open.
      if (level === 'all') return { verdict: 'allow', ruleId: 'commands.all' }
      if (level === 'allowed') {
        if (everySegmentAllowed(text, allowedPrefixes)) return { verdict: 'allow', ruleId: 'commands.allowed' }
        return fromSetting(policy.permissions.unmatched, 'commands.unmatched')
      }
      return { verdict: 'deny', ruleId: 'commands.off' }
    }
  }
}

/**
 * Decide one request. Nobody to answer (a scheduled or CI run) turns `ask` into a refusal, or leaves it waiting when
 * `unattended.whenNobody` is `wait`. What the policy allows or refuses outright is the same for everyone.
 */
export function decide(request: PolicyRequest, ctx: DecideContext): Decision {
  const d = base(request, ctx)
  if (d.verdict !== 'ask' || ctx.attended || ctx.policy.unattended.whenNobody === 'wait') return d
  return { verdict: 'deny', ruleId: `unattended.${d.ruleId}` }
}

/** A short, secret-free line for the audit event: what kind of request this was. */
export function describeRequest(request: PolicyRequest): string {
  switch (request.kind) {
    case 'tool':
      return `tool ${request.toolKind}`
    case 'terminal':
      return 'terminal'
    case 'fs.write':
      return 'file write'
    case 'gate':
      return `gate ${request.gate}`
    case 'pull-request':
      return 'pull request'
    case 'push':
      return 'push'
    case 'for-each':
      return `for-each ${request.count} items`
  }
}
