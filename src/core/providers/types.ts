import type { AgentPlanEntry, AgentToolCall, CommandAccess, EffortLevel, Usage } from '@shared/domain'
import type { QuotaWindow } from '@shared/spend'
import type { McpServerSpec } from '../mcp/host'
import type { ToolKind } from '../policy/decide'

/** A tool call a CLI provider wants permission for. Everything in it comes from the model, so it is untrusted. */
export interface PermissionAsk {
  /** The tool, e.g. `Bash`. */
  tool: string
  /** The shell command for `Bash`, the path, URL or input for other tools. As it was sent and never cut: the gate judges all of it. Untrusted. */
  text: string
  /** What the agent says the call does (ACP). Unset for the Claude CLI, whose tool names the app maps itself. */
  toolKind?: ToolKind
  /** The call names a file outside the folder the tool runs in (checked by the app on the real path, ADR-0140). The policy never allows it on its own. */
  outsideProject?: boolean
}

/** The user's answer. A refusal goes back to the tool as an ordinary denial; the step carries on. */
export type PermissionAnswer = { allow: true } | { allow: false; reason?: string }

/** What the app offers an ACP agent that asks to use files and terminals through it (ADR-0054). */
export interface AgentWorkspace {
  readFile(path: string, opts: { line?: number | null; limit?: number | null }): Promise<string>
  writeFile(path: string, content: string): Promise<void>
  /** Present only when the policy runs terminals in the app. */
  terminals?: {
    create(request: { command: string; args?: string[]; cwd?: string | null; outputByteLimit?: number | null }): Promise<string>
    output(id: string): { output: string; truncated: boolean; exitStatus?: { exitCode: number | null; signal: string | null } }
    waitForExit(id: string): Promise<{ exitCode: number | null; signal: string | null }>
    kill(id: string): void
    release(id: string): void
  }
}

export interface GenerateRequest {
  system?: string
  prompt: string
  /** False for a step that only judges (a review): a CLI that may not edit is told to read and answer, not to propose files. */
  proposeFiles?: boolean
  /** Resolved model; may be undefined for CLI providers that have their own default. */
  model?: string
  /** How hard the Claude CLI thinks (`--effort`, ADR-0135). Every other provider ignores it. Unset: the CLI's own default. */
  effort?: EffortLevel
  /** The most turns the Claude CLI may take in this call (`--max-turns`, ADR-0166). Every other provider ignores it. Unset: the CLI's own. */
  maxTurns?: number
  /** Output tokens the answer may use. Only the Anthropic API takes it (it needs a limit); others ignore it. Unset: the provider's default. */
  maxOutputTokens?: number
  /**
   * Where the provider may cache the start of the request: `promptChars` is how many characters from the start of `prompt` (after
   * the system text) stay the same for the whole run, `system` marks a stable system text with no such prefix. Set only when the
   * engine found a later call that reads the same start on the same model. Providers that cache by themselves, or not at all, ignore it.
   */
  cache?: { promptChars?: number; system?: boolean }
  /**
   * How many characters from the start of `prompt` are the same for the whole run (the task, the project files, notes). An ACP
   * agent that keeps one conversation across steps uses it to avoid sending that text again when nothing in it changed.
   */
  stablePromptChars?: number
  /** Project folder; CLI providers run inside it. */
  cwd?: string
  /**
   * The run may let a CLI provider edit the project folder directly (ADR-0031): an attended run with a project folder.
   * Ignored by API providers and by CLI providers that have no `editArgs`.
   */
  allowEdits?: boolean
  /** Nobody is watching this run (schedule, CI, autopilot). The Claude CLI then ignores the folder's own settings files (ADR-0140). */
  unattended?: boolean
  /**
   * Leave out the second, stronger model the person may have set up in their own Claude CLI (ADR-0173). Set on the autopilot's runs only:
   * its calls are not in the usage the CLI reports for the step's model. Every other provider ignores it.
   */
  disableAdvisor?: boolean
  /**
   * What the tool may run besides editing (ADR-0034), already resolved for this run. Used only together with
   * `allowEdits`, and only by the Claude CLI; ignored by every other provider.
   */
  commandAccess?: CommandAccess
  /** Asked for each tool call the CLI needs a person's answer for. Without it such calls are refused, as before. */
  onPermission?: (ask: PermissionAsk) => Promise<PermissionAnswer>
  /** ACP only: files and terminals through the app. Without it the client declares neither and the agent uses its own. */
  workspace?: AgentWorkspace
  /** ACP only: MCP servers the agent may start, Forgeloop's own among them (ADR-0056). */
  mcpServers?: McpServerSpec[]
  /** ACP only: images that go with the prompt when the agent takes them (the previous device step's screenshots). */
  images?: { mimeType: string; data: string }[]
  /** ACP only: the agent asks the person for a value. `undefined` declines. Without it the client does not offer elicitation. */
  onElicit?: (ask: { message: string; field: string }) => Promise<string | undefined>
  /** ACP only: a session that outlives this call, and what the step wants set on it (ADR-0055). */
  session?: {
    /** Calls with the same key share one agent session; the engine closes them when the run ends. */
    key?: string
    /** The agent's own id of an earlier session to continue, when it can (a resumed run). */
    resume?: string
    config?: { model?: string; thoughtLevel?: 'fast' | 'balanced' | 'strong'; mode?: string }
  }
  signal: AbortSignal
}

export type Chunk =
  | { type: 'text'; text: string }
  /** Usage to add to what was already reported. `costUsd` is the provider's own figure and beats the price table. */
  | { type: 'usage'; usage: Partial<Usage> }
  /** The agent's reasoning (ACP): audit trail only, never part of the answer. */
  | { type: 'thought'; text: string }
  /** How the agent's session started, and anything the app could not set on it (ACP). Once per call. */
  | { type: 'session'; sessionId: string; how: 'new' | 'resume' | 'load'; notes: string[] }
  /** The agent's plan, whole, each time it changes (ACP). */
  | { type: 'plan'; entries: AgentPlanEntry[] }
  /** How full the agent's context window is (ACP, Claude CLI). `compactWindow`: what the Claude CLI may fill before it compacts (ADR-0133). */
  | { type: 'context'; used: number; size: number; compactWindow?: number }
  /** The Claude CLI compacted the conversation (ADR-0133): how full it was, and whether it was the automatic limit. */
  | { type: 'compacted'; preTokens?: number; trigger?: 'auto' | 'manual' }
  /** An agent's tool call or an update to one (ACP, Claude CLI). */
  | { type: 'tool'; call: AgentToolCall }
  /** What the provider says about its own limits right now (Claude CLI: the 5-hour and weekly windows). Whole, replaces the last report. */
  | { type: 'quota'; windows: QuotaWindow[] }

/** A model backend. Implementations stream text and may report usage (possibly estimated). */
export interface ModelProvider {
  readonly id: string
  readonly name: string
  /** The provider takes cache hints (`GenerateRequest.cache`) and reports cache tokens. Only then does the engine plan for it. */
  readonly supportsPromptCache?: boolean
  generate(request: GenerateRequest): AsyncIterable<Chunk>
  /** Asks the configured endpoint which models it offers. Optional: CLI providers have no endpoint to ask. */
  listModels?(signal: AbortSignal): Promise<string[]>
  /** Closes sessions kept open for a run (ACP). `prefix` is `<runId>:`. */
  closeSessions?(prefix: string): Promise<void>
}
