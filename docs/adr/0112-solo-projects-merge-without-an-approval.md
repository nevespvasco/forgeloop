# ADR-0112: Solo projects: merging without an approval, on the checks alone

* Status: Proposed
* Date: 2026-12-13
* Amends: [ADR-0095](0095-merging-on-the-integration-branch-only.md) (the human Approve), [ADR-0105](0105-evidence-per-commit-and-a-risk-band.md) (when the evidence is required)

## Context

ADR-0095 makes a person's Approve on the latest commit a condition of every merge, and says "teams with no required reviewer must still have an Approve; that is deliberate". That holds for a team. For someone who works alone it can never be met: the pull requests are opened with the person's own GitHub token, and GitHub does not let the author of a pull request approve it. Every task of a solo project stops at "Waiting for a review", for ever.

## Decision

* `EditionProjectConfig.mergeWithoutApproval` (default `false`) lets one project merge **without an approval**. It is a per-project choice, made in the setup under *Branches and merge → How changes get merged → Merge on its own (solo)*. It is stored in `edition.json` like the rest of the setup: machine-local, never exported.
* `decideMerge` leaves out **only** the "No person has approved the latest commit" reason. Everything else is unchanged and still a "no": the base is the integration branch and never a production branch, not a draft, checks `success` (none is not a pass), mergeable, no review asking for changes, every thread resolved, no comment that may still ask for something, no older overlapping pull request.
* In that mode **the record of the checks on the latest commit is always required** (ADR-0105), whatever `requireEvidence` says. With nobody looking, the evidence of that exact commit takes the place of the approval; a new push brings new evidence and old evidence never carries over.
* Review requests still go out to whoever is named (the lists may be empty), and a review that asks for changes still starts a fix run; only the approval stops being a condition.
* The merge target is still checked against the production branches by `assertNotProd` inside `assertMergeAllowed`, whatever the switch says.
* If GitHub refuses the merge (typically a rule on the integration branch that asks for a review), the task stays in *waiting for a review* with a reason in words: "GitHub did not merge it… switch that rule off for it on GitHub, or ask someone to approve". It is never retried in a loop and never blocked: the next look tries again.

## Consequences

* A solo developer's tasks can reach the integration branch. What stands between a task and the branch is the green checks on the latest commit and a recorded verification, not a person; the setup says so in a warning next to the choice.
* The default is unchanged: a project that does not switch it on behaves as ADR-0095 says.
* Nothing reaches a production branch in either mode.
* Tested in `edition-policy` (the gate, both modes, every condition that still refuses, the stored default), `edition-orchestration` (a solo task merges with no approval; no evidence waits; GitHub's refusal is said in words) and `edition-api` (the field survives a save, in the core and in the mock).

## Alternatives considered

* **Approve with a second account or a bot.** It needs a second identity to look after, and it would make the gate say "a person approved" when no person did.
* **Count the author's own approval-like signal (a label, a comment).** Any text a person or a model can write would become a way past the gate.
* **Turn the whole gate off for solo projects.** Too much: the checks, the threads and the production guard are not about who is looking.
* **A delay before the merge so the person can step in.** Possible later as an addition; it is not needed to make the first step safe.
