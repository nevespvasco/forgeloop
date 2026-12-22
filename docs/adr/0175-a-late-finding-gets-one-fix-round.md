# ADR-0175: A late finding gets one fix round

* Status: Accepted (the wording about earlier notes, and the end after a late fix round that fails: superseded by [ADR-0176](0176-the-same-files-are-not-judged-twice-and-a-late-disagreement-waits-for-a-person.md))
* Date: 2026-12-22
* Supersedes in part: [ADR-0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md) (the round limit)

## Context

The confirming round of a verified loop fixes nothing. It was allowed one round past the limit so that it could run, but when it then
failed, the run ended with nothing able to act on the finding. One task was blocked twice this way: a public contract review failed in the
confirming round on a change it had called non-blocking in the first, and after a resume the task coverage did the same with a note it had
made in three rounds. Both reviewers had their previous answer in front of them.

## Decision

* When a confirming round fails on the last allowed round, the loop grants one more round, which fixes, and the confirming round that may
  follow it. Once per run of the loop; a resume is a new run of it (ADR-0113).
* If that fix round still fails, the loop ends there. The stall, drift and hopeless stops of ADR-0116 and ADR-0169 apply as before.
* A failure at the limit in a round that fixes gets nothing: its fixes have already had their rounds.
* So that fewer findings arrive late, the task coverage is told that replacing or removing something a person could see is a finding and
  never an extra, and that a part which holds only in some cases is partial. The public contract review is told that an unrecorded change
  a caller can see is a finding. Both say: as soon as you see it, in any round, even if you only noted it before.

## Consequences

* A run can take up to two rounds more than before, so it costs more. That happens only in runs that would otherwise have ended blocked,
  where a resume costs more still: it runs every reviewer again.
* It applies to every verified loop: the Autopilot's task and fix factories and factories a person made.
* A second late finding still blocks the run.
* Tested in `tests/engine-resume-loops.test.ts` and the `late-finding-at-the-limit` case of `npm run eval`. The eval's answers are
  scripted, so whether a model follows the new wording is only known from real runs.

## Alternatives considered

* **More rounds for every run**: raises the ceiling for tasks with a real problem too.
* **Accept whatever a reviewer had noted before**: would have let through a real change to what a person sees.
