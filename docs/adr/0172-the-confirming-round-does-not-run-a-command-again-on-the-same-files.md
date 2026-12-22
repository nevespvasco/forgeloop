# ADR-0172: The confirming round does not run a command again on the same files

* Status: Accepted
* Date: 2026-12-22
* Supersedes in part: [ADR-0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md) (the project checks in the last round)

## Context

A verified loop may end with one round that only confirms: nothing is fixed in it, the task coverage looks at the end state once more, and
so does each reviewer a fix touched (ADR-0155). The project's checks (`baseline`) still ran in it. In one run that round spent 26 seconds
on the checks and 191 on the end-to-end specs, on files no step had changed since the same commands passed.

## Decision

* In the confirming round a **command** step that verifies `baseline` (the project's checks, the changed specs of ADR-0156) is skipped when
  it ran in the round before and the files are proven to be the ones it read. The skip reason starts with `REMEMBERED_PASS_PREFIX`, so it
  counts as a pass.
* The proof is `EngineHost.changeStamps` taken **just before the command runs** (after its approval) and again when the confirming round
  reaches it. The stamps at the end of the round are not used: the guard on protected files (ADR-0126) and the steps after the command
  may change files, and the end of one round nearly always equals the start of the next.
* Any doubt runs the command: no stamps, an error, a file that could not be read (`null`), or a command that changed files itself.
* Only the confirming round does this. In every other round the project's checks run, as before. A check a model does is not affected.
* What readers take from the last round is kept. The warnings about checks that already failed on the base are repeated in the confirming
  round's result, and the pull request's list of specs looks past a remembered skip to the round that ran them. A skip because the change
  touches no spec still means there is nothing to list.

## Consequences

* The confirming round costs the reviews it is there for. No model call is added; the stamps are hashes of the changed files.
* A flaky test is no longer given a second chance to fail in that round. It passed on these files, and the pull request's own checks run it
  again.
* The stamps cover what git lists as changed. An ignored file (an installed package, an environment file) that changes between the two
  rounds is not seen. Nothing in the confirming round writes one before the commands.
* Memory lives in the running loop only: a resume runs every command again (ADR-0113 unchanged).
* Tested in `tests/confirming-round-commands.test.ts`.

## Alternatives considered

* End the loop without a confirming round: the task coverage would not judge the end state.
* Compare the stamps of the ends of two rounds: it does not prove what the command read.
