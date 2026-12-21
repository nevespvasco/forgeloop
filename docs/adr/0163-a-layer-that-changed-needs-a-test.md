# ADR-0163: A layer that changed needs a test

* Status: Accepted
* Date: 2026-12-21

## Context

A recorded task changed a server and a front end and added tests for the server only. The task asked for unit tests with a fake client and got them; nothing asked for the front end's.

## Decision

* `shared/test-layers.ts` takes the run's changed paths (`EngineHost.changedPaths`) and names the top-level folders where code changed and no test did. Tests in the same folder cover it; a root test folder (`tests`, `e2e`…) covers a back end but not a front end (`web`, `client`, `frontend`, `ui`, `renderer`). Styles, text, data, pictures and files at the root need none.
* It is reported with the findings of [ADR-0160](0160-tests-an-agent-weakened-are-found-by-the-app.md), in fixed words, and fails the project-checks category for the round. No model is called.
* The label `autopilot:no-tests`, as a whole word in the task text, switches it off. It is compared and never put in a prompt.

## Consequences

* A heuristic by folder: a project whose tests live elsewhere than the folder of the code, or at the root for a front end, needs the label or a test in the folder.
