# ADR-0128: Verification stops polishing documents, and conceptual tasks are asked about before they start

* Status: Accepted
* Date: 2026-12-14
* Builds on: [ADR-0113](0113-resume-continues-inside-loops-and-groups.md) (resume), [ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md) (stalls), [ADR-0118](0118-failures-are-kept-in-a-ledger-not-in-memory.md) (the ledger), [ADR-0109](0109-obsidian-vault-integration.md) (task notes)

## Context

A task note whose scope said "apenas conceptual" (conceptual only) was run like any other. The agent wrote one 78 KB design document and
no code. The verification loop then ran the interface, design and performance reviewers on that document, and in a long text a reviewer
always finds something new. The failing checks changed from round to round, so the stall rule of ADR-0116 (the same check failing
in each of the last rounds) never fired. Each Resume started a fresh budget and a fresh stall history (ADR-0113), so the rounds
added up to more than twenty over several runs, and the only thing the ledger kept was "UI review, Design still failing after 19 rounds".
The cause was nowhere in the app.

## Decision

* **A second stop rule** (`verificationDrifting`, `DRIFT_ROUNDS = 4` in `shared/verification.ts`): when each of the last four rounds had
  something failing and every file that round's fix step proposed was documentation (`isDocsPath`), the loop stops with a failure that says
  so. It looks at what the fix steps proposed, not at the whole diff: unrelated code edits already in the worktree must not hide the pattern.
  The existing stall rule stays as it is.
* **A reason in plain words on the failure** (`explainVerificationFailure` in `shared/failures-helpers.ts`): built from the run's own
  records, with no model call. It names the rounds that failed and the checks, whether the fix steps only wrote documentation (and the
  file and size), and whether one check failed every round or a different one each time. It is stored as `FailureRecord.explanation`
  (optional, cleaned and capped like the message) and shown in the failures panel under "Why this happened". A cancelled run gets it too.
* **A question before a conceptual task starts** (`shared/scope.ts` in the edition, `conceptualScope`): the scheduler matches the task's
  title and text against fixed wording in Portuguese and English ("apenas conceptual", "design only", "no implementation"…). On a match,
  and before a run starts or any allowance is used, the task is blocked through the lifecycle's own `block`, and the source is told, with
  a fixed question: edit the task to say what to build, or that a document is the whole deliverable, then press Resume.
* **A warning on a repeated Resume** (`repeatedResumeWarning`, `RESUME_WARN_AT = 3` in `shared/failures-helpers.ts`): when a task is resumed and
  the runs it came from (`resumedFrom`, at most ten, cancelled ones skipped) failed the same verification failure each time, the comment
  the edition posts on the task says which attempt this is. It only says it: the Resume still goes ahead, and the fresh budget of ADR-0113 stays.
* **The task carries the why** (`reasonWithContext` in the edition's `shared/failure.ts`): the Work list and the task page show only a task's
  `reason`, in every source (a task note is never commented on). When a run fails, the reason is the engine's line, cut short, then "Why:"
  and the explanation, fitted to the 500 characters a row holds. The repeated-Resume warning is also kept as the reason while the task works again.
* **Asked once**: the row keeps `scopeAsked` (optional), so a Resume puts the task back in the queue and it goes ahead as written. The
  label `autopilot:scope-confirmed` skips the question up front. The match is only compared and shown quoted, capped and cleaned; the task
  text is never put in a prompt or a command (ADR-0123 still holds).

## Consequences

* A task that really is a design now costs one question and, after the answer, a run that stops within four rounds if the reviewers
  keep polishing; it no longer runs for twenty.
* Wording is a heuristic: a conceptual task phrased differently is not asked about and relies on the drift rule. A task that mentions
  "design only" in another sense is asked once and a Resume settles it.
* There is no separate design-only mode: the answer is Resume, and the task is checked as before. A check set for documents is future work.
* Tested in `tests/verification.test.ts` (drift rule), `tests/failure-explanation.test.ts`, `tests/autopilot-scope.test.ts` and the scheduler
  scenario in `tests/edition-orchestration.test.ts`.

## Alternatives considered

* **Asking a model whether the task is conceptual**: costs a call per task, and its answer could be steered by the task text. Fixed wording is predictable, and a miss is caught by the drift rule.
* **Skipping the interface and design reviewers for documentation changes**: hides real problems in a document that is meant to be a design, and does not tell the person why the task went wrong.
* **Making Resume keep the earlier stall history**: a person pressing Resume expects a fresh start (ADR-0113), so the repeat is warned about and not enforced.
