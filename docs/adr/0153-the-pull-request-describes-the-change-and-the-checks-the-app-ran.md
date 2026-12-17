# ADR-0153: The pull request describes the change and the checks the app ran

* Status: Accepted
* Date: 2026-12-17

## Context

An autopilot pull request's description is rendered from the `pr` step's body template, and the default is `{{previous}}`. In a
verified loop that is the last reviewer's answer: on one task it was the UI review of round 3, which judged the change and did not
describe it. The decision the model took on an ambiguous point, and the tests it ran, were in the implementation's answer and never
reached the pull request. The project's checks that the app ran (typecheck, tests, build, lint, format) were not shown either. The commit
message was the task title only.

## Decision

* The task factory sets the `pr` body (`pullRequestBody`, `core/editions/autopilot/factory-builder.ts`) to the implementation's answer,
  or to the last slice's answer and the plan of slices, followed by what the verification's fixes changed. The shared `autopilot`
  template is not changed.
* The description is the answer as a reader needs it (`describedText`): a proposed file becomes one line naming it, and the fenced blocks
  the app reads (`verification`, `base-check`, `premises`, `followups`, `questions`) are taken out. Ordinary code samples stay.
* The pull request service adds **Checks the app ran** (`checksTheAppRan`, `core/integrations/pull-request.ts`) from the last `baseline`
  or `slice-check` measurement. It uses only fixed words and check names, and marks a failure that the base measurement had too
  (ADR-0150). Nothing the checks or a model printed gets in.
* The commit message is the title, a blank line, then the description's first prose paragraph (`commitMessageFor`): headings, lists,
  fences and quotes are skipped, control characters removed, lines that read as trailers (`Co-authored-by:`, `Signed-off-by:`) dropped,
  capped at 1,200 characters. It is stored on the plan as the optional
  `commitMessage`, so it is fixed when the plan is made and goes to git as one argument. A plan without it commits with the title, as before.

## Consequences

* The description is model text, as it was before. It is posted only through the existing pull request step, after its gate and policy.
* The assisted app's pull request steps also get a commit body when their description starts with prose. The person sees that
  paragraph in the plan they approve.
* "After review" shows the last fix that ran, or "Nothing to fix yet." when the first round passed.

## Alternatives considered

* **Have a model write the description.** Rejected: one more call per task, and the implementation already wrote it.
* **Paste every reviewer's answer.** Rejected: long, repetitive, and it judges instead of describing.
