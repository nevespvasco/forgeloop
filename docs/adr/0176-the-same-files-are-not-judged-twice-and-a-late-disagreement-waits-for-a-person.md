# ADR-0176: The same files are not judged twice, and a late disagreement waits for a person

* Status: Accepted
* Date: 2026-12-22
* Supersedes in part: [ADR-0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md) (the task coverage in every last
  round), [ADR-0175](0175-a-late-finding-gets-one-fix-round.md) (the wording about earlier notes, and how a run ends when the late fix
  round does not settle it)

## Context

One task was run many times on successive versions. In the two latest versions, four of the fourteen confirming rounds on record failed, and
each time on something the same reviewer had already written down as a note in an earlier round. Twice the task coverage had passed one round
before, on exactly the same files, and answered the other way when asked again. The late fix round of ADR-0175 then paid for more rounds, and
the run still ended blocked, with finished work that nobody could see.

Three things caused it. A model asked twice about the same change may answer differently, so asking again is a chance to fail and not more
certainty. The reviewers were told to report a matter "even if you only noted it before", which asks for that change of mind. And a run that
had passed everything once ended the same way as one that never worked.

## Decision

* **The same files are not judged twice.** The task coverage is left out of the confirming round when it ran and passed in the round before
  and the files are proven to be the ones it read: the stamps taken just before it ran equal those at the end of the round, none `null`. In
  doubt it runs. A coverage only remembered from an earlier round always runs, as before.
* **A note is shown, not turned into a finding later.** The words "even if you only noted it before" are gone. A reviewer's block may carry
  `notes`, asked of the task coverage and the public contract review. They never fail a round, and the pull request lists them under *Known
  issues*, capped and inert. What counts as a finding is unchanged.
* **A late disagreement opens a pull request held for a person.** Where a verified loop would end "still failing after N rounds", after the
  late fix round, it ends as `held` when the engine's record says all of this:
  * the run is an Autopilot run, and an earlier round of it had nothing failing;
  * the project's checks passed in the last round, and no command or device check failed;
  * the security review did not fail and has read the last fix;
  * the task coverage is part of the plan and, when it is what fails, the task lists criteria and every one is met.

  The pull request starts with what is open, including any review that has not read the final change.
* **The app never merges a held pull request.** The task keeps `needsPerson`, and `decideMerge` refuses while it is set, whatever the
  project's settings, an approval or a later record say. A fix run has no task coverage, so its clean record must not lift the hold. The
  person merges it on the host, or starts the task again.

No model call is added; the first point removes one.

## Consequences

* A task that converged and then met a change of mind ends with something to read instead of a blocked row.
* A second look at unchanged files sometimes finds something real. That chance is given up; the notes of the first look are shown instead.
* A round that is stalled, drifting, without a usable answer or failing on commands still ends the run as before.

## Alternatives considered

* Ask several times and take the majority: more calls, for a question that already had an answer.
* Ignore what a confirming round says: it does find real problems in what a fix touched.
* Let a held pull request merge on an approval: a project may merge without one, and an approval does not say the open point was read.
