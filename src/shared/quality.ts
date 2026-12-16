/** The code quality server set up from the app (ADR-0137): what the window may know about it. No secret is ever part of these. */

export type QualityState = 'no-docker' | 'image-missing' | 'low-map-count' | 'stopped' | 'starting' | 'password-unknown' | 'no-token' | 'ready'

export interface QualityStatus {
  state: QualityState
  /** What the user should read, in plain words. */
  message: string
  hasToken: boolean
}

export interface QualityIssue {
  file: string
  line: number
  severity: string
  rule: string
  message: string
}

export interface QualityReport {
  gate: 'OK' | 'ERROR' | 'NONE'
  failedConditions: string[]
  issues: QualityIssue[]
  total: number
  clean: boolean
  /** The report as plain text for a step to hand to a model. Inert: it is never a command or a template. */
  text: string
}
