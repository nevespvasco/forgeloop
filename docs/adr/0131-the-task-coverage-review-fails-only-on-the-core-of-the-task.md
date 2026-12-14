# ADR-0131: The task coverage review fails only on the core of the task

* Status: Accepted
* Date: 2026-12-14

## Context

One Autopilot task (a movie search app, 7 slices) stopped after 4 verification rounds and 18M input tokens. The project's own tests
and every other reviewer passed (315 of 315 tests, UI, performance, security, data and API). Only the task coverage review failed,
in each round, for the same three parts of the task: a shared-element transition that needs a library the project does not use,
Lighthouse and load-time targets that need a browser and a measurement the agent does not have, and an official logo it cannot
download. The agent said so in its own answers and the reviewer kept asking. ADR-0116 stopped the loop, but the stop came late and the
task ended blocked although its working part was done.

The task coverage review was the only reviewer told to answer "pass" only when every part of the task is done.

## Decision

* The task coverage review answers "pass" when every part of the **core** of the task is done.
* A part the task marks as optional ("Desejável", nice to have, optional), and a part that can only be checked with a tool the agent
  does not have here (a browser, Lighthouse, a timing measurement), never fails the review. The reviewer lists it in `extras` with one
  short line saying it was not checked. Extras already warn a person and never fail a review (ADR-0085).
* A task text is where the line is drawn: a person who wants a part to block writes it in the core. Nothing else about the review
  changes; a missing or unclear verdict block is still not a pass.

## Consequences

* A task with parts nobody can verify in a run ends verified when its core is done, and the person sees what was left out in the
  extras of the pull request.
* A reviewer may now let through something the task did want. The person reads the extras before merging, and merge still goes
  through `decideMerge`.
* Tested in `tests/verification.test.ts` (the prompt). Whether a model follows the wording is covered by `npm run eval`.

## Alternatives considered

* Open a draft pull request when only the task coverage review is stalled: changes the engine and the failure ledger; left for a
  later decision if the wording is not enough.
* Fewer rounds (`maxIterations` 2): saves tokens but also gives real findings fewer chances to be fixed.
