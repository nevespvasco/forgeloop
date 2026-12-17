import type { DeviceStepConfig, Factory, Step } from '@shared/domain'
import { appPlatformsOf, appRunOf, deviceStepNeedsProject } from '@shared/domain-helpers'
import { checkAppRunStep } from '../app-run/check'

/**
 * How a leaf step (not a loop, not a parallel group) is carried out. Four ways, and the compiler lists every place
 * that must say something about each: a `Record<LeafKind, …>` stops building until a new kind is handled.
 *
 * - `command`: one shell command in the project folder (never templated, approved first).
 * - `device`: a "Run the app" step on web, Android or iOS (ADR-0036, ADR-0065).
 * - `quality`: the local code quality server scans the project folder (ADR-0137).
 * - `pull-request`: commit, push and open a pull request after the user approved the plan (ADR-0033).
 * - `model`: a model writes the output (plan, review, document, custom …).
 */
export type LeafKind = 'command' | 'device' | 'pull-request' | 'quality' | 'model'

export function leafKindOf(step: Pick<Step, 'kind'>): LeafKind {
  const kind = step.kind
  switch (kind) {
    case 'command':
      return 'command'
    case 'device':
      return 'device'
    case 'pull-request':
      return 'pull-request'
    case 'quality':
      return 'quality'
    case 'plan':
    case 'generate':
    case 'review':
    case 'refine':
    case 'test':
    case 'document':
    case 'custom':
      return 'model'
    case 'loop':
    case 'parallel':
    case 'for-each':
    case 'route':
      throw new Error(`A ${kind} step is not a leaf: it has no way of being carried out by itself.`)
    default:
      // A new step kind does not build until it is placed above.
      return kind satisfies never
  }
}

export interface LeafTraits {
  /** A model writes the step's text. A pull request is written by a model only when its `writer` says so (ADR-0033). */
  usesModel(step: Step): boolean
  /** The step runs the project's own code, so it asks before it runs unless the factory trusts commands (ADR-0010). */
  asksBeforeUnlessTrusted: boolean
  /** Shown for approval after it is produced, whatever the step's `gate` or the factory's trust say. */
  alwaysAsksAfter: boolean
  /** The person may replace the output at the approval. A pull request's text is not editable there: the plan is derived. */
  outputEditable: boolean
}

export const LEAF_TRAITS: Record<LeafKind, LeafTraits> = {
  command: { usesModel: () => false, asksBeforeUnlessTrusted: true, alwaysAsksAfter: false, outputEditable: true },
  device: { usesModel: () => false, asksBeforeUnlessTrusted: true, alwaysAsksAfter: false, outputEditable: true },
  'pull-request': { usesModel: (step) => step.pullRequest?.writer === 'model', asksBeforeUnlessTrusted: false, alwaysAsksAfter: true, outputEditable: false },
  quality: { usesModel: () => false, asksBeforeUnlessTrusted: true, alwaysAsksAfter: false, outputEditable: false },
  model: { usesModel: () => true, asksBeforeUnlessTrusted: false, alwaysAsksAfter: false, outputEditable: true }
}

/** What the host this run was started with can do. */
export interface LeafHostCaps {
  pullRequests?: boolean
  devices?: boolean
  web?: boolean
  quality?: boolean
}

/**
 * Why a leaf step cannot run, found before any approval is asked and before anything boots; `undefined` when it can.
 * Half-filled steps and a build that lacks what the step needs fail here, with a message that says what to do.
 */
export function leafProblem(step: Step, factory: { context: Pick<Factory['context'], 'projectPath'> }, caps: LeafHostCaps): string | undefined {
  const kind = leafKindOf(step)
  if (kind !== 'command' && step.target) return `Step "${step.title}" has a device target, which only command steps can use.`
  switch (kind) {
    case 'command':
      return step.command?.trim() ? undefined : `Command step "${step.title}" has no command.`
    case 'pull-request':
      return caps.pullRequests ? undefined : 'This build cannot open pull requests.'
    case 'quality':
      if (!caps.quality) return 'This build has no code quality server.'
      return factory.context.projectPath ? undefined : 'A code quality step scans the project folder. Choose one in Setup → Project.'
    case 'device': {
      const app = appRunOf(step)
      const problem = checkAppRunStep(step.title, app)
      if (problem) return problem
      const platforms = appPlatformsOf(app)
      if ((platforms.includes('android') || platforms.includes('ios')) && !caps.devices) return 'This build cannot run steps on an emulator or simulator.'
      if (app?.web && !caps.web) return 'This build cannot start a web app.'
      const needsFolder = Boolean(app?.web) || (['android', 'ios'] as const).some((platform) => app?.[platform] && deviceStepNeedsProject({ ...(app[platform] as DeviceStepConfig), platform }))
      if (needsFolder && !factory.context.projectPath) {
        return app?.web ? 'This step starts the web app from the project folder. Choose one in Setup → Project.' : 'This device step installs an app or runs tests, so it needs a project folder. Choose one in Setup → Project.'
      }
      return undefined
    }
    case 'model':
      return undefined
  }
}

