# ADR-0167: A change to the UI with no spec runs the whole end-to-end script

* Status: Accepted
* Date: 2026-12-21

## Context

[ADR-0156](0156-the-app-runs-the-end-to-end-specs-a-change-touches.md) runs only the specs a change adds or changes. A change to the UI that touches no spec ran no end-to-end test at all, and a plan may also name no spec.

## Decision

* A project switch `e2eWholeSuite` (off by default: it can take up to 15 minutes). With it on, the `changedSpecs` step carries `changedSpecsFallback`. When the run's verification includes `ui` and no spec was found (changed or planned), the project's own end-to-end command runs once per run, with no spec arguments. The command is the same literal argument vector detected from the project, never text from a model.
* Only once per run: later rounds skip as before.
* Planned decisions ([ADR-0159](0159-a-task-may-be-planned-on-the-strong-model-and-built-on-the-middle-one.md)) appear in the pull request under "Decisions to confirm", as inert code spans built from the stored run. Nothing waits on them.

## Consequences

* A project that wants every UI change seen by an end-to-end test pays the time on those tasks only.
