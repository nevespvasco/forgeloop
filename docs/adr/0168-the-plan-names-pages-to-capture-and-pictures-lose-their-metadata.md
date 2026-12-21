# ADR-0168: The plan names pages to capture, and pictures lose their metadata

* Status: Accepted
* Date: 2026-12-21

## Context

The `ui-run` step took one picture of the app's first page, so a change to another page was never seen. And a screenshot committed to the pictures branch carries whatever its PNG carries besides pixels (text chunks, profiles, times).

## Decision

* The `build-plan` block of the plan ([ADR-0159](0159-a-task-may-be-planned-on-the-strong-model-and-built-on-the-middle-one.md)) may carry `routes`: at most five paths on the app. `isSafeRoute` keeps only a slash, plain segments, no `..`, no query, no fragment, no host; anything else is dropped. After the first picture, `ui-run` captures each route on the same origin as the address it started (`new URL(route, url)`, origin re-checked), one more picture each, and a page that cannot be captured is a line in the step, never a failure. Nothing is added when there is no plan, so a run without `planThenBuild` is as before. No model call is added.
* `stripPngMetadata` (pure, no dependency) keeps only the chunks that draw the picture and refuses bytes that are not a whole PNG. `publishScreenshots` runs every picture through it before it is committed. It does not re-encode the pixels.

## Consequences

* The pictures reach the pull request. A reviewer reads them only on a provider that takes images (ACP agents with `attachScreenshots`); the Claude CLI reviewer still reads the diff and the checks.
