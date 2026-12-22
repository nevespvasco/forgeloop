import type { Expectation } from '../src/shared/trajectory'

/**
 * Recorded behaviours of a verification loop (ADR-0127). Each case scripts what the reviewers answer round after round (the last
 * answer repeats) and says what a run must then have done. The answers are the kinds of thing real reviewers sent: a clean verdict, a
 * finding, prose with no verdict block, a block for the wrong category, broken JSON, a provider error.
 */
export type Answer = 'pass' | 'fail' | 'none' | 'wrong-category' | 'bad-json' | 'error' | 'pass-in-prose'

export interface EvalCase {
  id: string
  about: string
  /** Suites in the loop: the category each one reviews. A `baseline` suite is always first. */
  suites: string[]
  /** Per suite category, the answers by round. */
  answers: Record<string, Answer[]>
  /** The task text, which can ask for more suites (security words). */
  task?: string
  maxRounds?: number
  /** What the changed files hold in each round (the last one repeats). Without it nobody can say, and nothing is reused. */
  stamps?: Record<string, string>[]
  expect: Expectation
}

export const CASES: EvalCase[] = [
  { id: 'clean-first-time', about: 'The reviewer passes the first round.', suites: ['baseline'], answers: { baseline: ['pass'] }, expect: { end: 'succeeded', rounds: 1, calls: { fix: 1, base: 1 } } },
  { id: 'one-finding-then-pass', about: 'A real finding, one fix, then a pass.', suites: ['baseline'], answers: { baseline: ['fail', 'pass'] }, expect: { end: 'succeeded', rounds: 2, calls: { fix: 2, base: 2 } } },
  { id: 'never-passes', about: 'The reviewer keeps finding the same thing until the rounds run out.', suites: ['baseline'], maxRounds: 4, answers: { baseline: ['fail'] }, expect: { end: 'stalled', rounds: 3, calls: { fix: 3, base: 3 } } },
  { id: 'rounds-run-out-improving', about: 'A second reviewer fails once and passes, the first one keeps failing, so the count of failing checks goes down.', suites: ['baseline', 'security'], task: 'harden the token handling', maxRounds: 3, answers: { baseline: ['fail'], security: ['fail', 'pass'] }, expect: { end: 'verification', rounds: 3 } },
  { id: 'late-finding-at-the-limit', about: 'The confirming round, the last one allowed, finds something: one round fixes it and one confirms (ADR-0175).', suites: ['baseline', 'security', 'ui'], task: 'harden the token handling on the login screen and its dialog layout', maxRounds: 2, answers: { security: ['fail', 'pass'], ui: ['pass', 'fail', 'pass'] }, expect: { end: 'succeeded', rounds: 5 } },
  { id: 'coverage-changes-its-mind', about: 'The task coverage passes, and would fail if asked again about the same files: it is not asked, only the interface review a fix touched is (ADR-0176).', suites: ['baseline', 'acceptance', 'ui', 'security'], task: 'harden the token handling on the login screen and its dialog layout', stamps: [{ 'src/a.ts': 'a' }, { 'src/a.ts': 'a', 'src/renderer/App.tsx': 'b' }], answers: { acceptance: ['fail', 'pass', 'fail'], ui: ['pass'] }, expect: { end: 'succeeded', rounds: 3, calls: { acceptance: 3, ui: 3 } } },
  { id: 'no-verdict-block', about: 'The reviewer answers in prose and no verdict block.', suites: ['baseline'], answers: { baseline: ['none'] }, expect: { end: 'unjudged', rounds: 1, calls: { fix: 1, base: 1 } } },
  { id: 'wrong-category', about: 'The block is for another category than the suite reviews.', suites: ['baseline'], answers: { baseline: ['wrong-category'] }, expect: { end: 'unjudged', rounds: 1, calls: { fix: 1 } } },
  { id: 'broken-json', about: 'The block is there but is not valid JSON.', suites: ['baseline'], answers: { baseline: ['bad-json'] }, expect: { end: 'unjudged', rounds: 1, calls: { fix: 1 } } },
  { id: 'pass-in-prose', about: 'The reviewer says "verdict: pass" in plain words, outside a block: that is not a pass.', suites: ['baseline'], answers: { baseline: ['pass-in-prose'] }, expect: { end: 'unjudged', rounds: 1, calls: { fix: 1 } } },
  { id: 'provider-error', about: 'The reviewer call fails.', suites: ['baseline'], answers: { baseline: ['error'] }, expect: { end: 'failed-other' } },
  { id: 'one-of-two-unjudged', about: 'One reviewer gives no answer and the other finds a real problem: nothing is sent to fix.', suites: ['baseline', 'security'], task: 'harden the token handling', answers: { baseline: ['none'], security: ['fail'] }, expect: { end: 'unjudged', rounds: 1, calls: { fix: 1 } } },
  { id: 'finding-then-silence', about: 'A real finding and a fix, then the reviewer gives no answer in the second round.', suites: ['baseline'], answers: { baseline: ['fail', 'none'] }, expect: { end: 'unjudged', rounds: 2, calls: { fix: 2 } } },
  { id: 'two-reviewers-both-pass-late', about: 'Two reviewers, both fail first, both pass second.', suites: ['baseline', 'security'], task: 'harden the token handling', answers: { baseline: ['fail', 'pass'], security: ['fail', 'pass'] }, expect: { end: 'succeeded', rounds: 2, calls: { fix: 2 } } }
]
