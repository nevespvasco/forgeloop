import type { WebRunConfig } from '@shared/domain'
import { AppError, type ErrorCode } from '../errors'

/** Who a dev server belongs to: the user (it stays until they stop it) or a run (it goes when the run does). */
export type AppOwner = { kind: 'user' } | { kind: 'run'; runId: string }

/** What a "Run the app" step gets back from starting the web part. */
export interface WebHandle {
  url: string
  /** Something already answered there (an earlier step, the user's own server), so this call started nothing. */
  reused: boolean
  /** How long the server took to start (spawn) and then to answer, in milliseconds; both 0 when reused. */
  startMs: number
  readyMs: number
  keep: WebRunConfig['keep']
  /** Ends what this call started when the step was set to stop it with the step; otherwise does nothing. */
  release(): Promise<void>
}

export interface WebStartInput {
  /** Identifies the project: its id, or its folder when the factory has none. One dev server per key. */
  projectId: string
  cwd: string
  config: WebRunConfig
  owner: AppOwner
  signal: AbortSignal
}

/** The part of the manager a run needs (a fake in tests). */
export interface AppRunProvider {
  startWeb(input: WebStartInput): Promise<WebHandle>
  /** Stops the servers a run owned (`keep: 'run'`). */
  releaseRun(runId: string): Promise<void>
}

/** The browser side of a web step: opening the address and taking the screenshot. Both come from the host (main process). */
export interface WebBrowser {
  open(url: string): Promise<void>
  /** A PNG of the page, or undefined when this build cannot take one. */
  capture(url: string, delayMs: number, signal: AbortSignal): Promise<Uint8Array | undefined>
}

/** A web start that failed, with the action it failed in, for the audit trail. */
export class WebStartError extends AppError {
  constructor(
    message: string,
    readonly phase: 'start-server' | 'wait-ready',
    code: ErrorCode = 'config'
  ) {
    super(message, code)
    this.name = 'WebStartError'
  }
}
