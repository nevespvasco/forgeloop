# ADR-0105: Evidence per commit, a risk band, and a merge gate that reads them

* Status: Proposed
* Date: 2026-12-12

## Context

The merge gate (ADR-0095) looked at the pull request's state on GitHub. Nothing tied what Forgeloop itself checked to the commit that would
be merged, so a push after the checks passed could be merged on old evidence, and a person reading the pull request could not tell what was
checked.

## Decision

* After the run that opens the pull request and after every pushed fix, the task records **evidence for that commit**: the categories that
  passed and failed in the run's last verification round, the warnings, the changed paths and a risk band. It is derived from the run's
  stored events and the paths, never from what a model says about itself. It is kept on the task (the last eight) and shown in the pull
  request description in one marked section that is replaced, never repeated.
* **`riskBand`** (low, medium, high) is computed in code from the categories the task needed, sensitive paths and the number of files. It
  informs people; it does not let anything past a check.
* The gate asks for evidence **on the latest commit** (`requireEvidence`, on by default). No record, a different commit or a failed category
  is a no. Old evidence never carries over to a new commit.
* **Project rules can only tighten** (`gateRules`): when the change touches a path prefix, a given category must have passed on the latest commit.
  Production protection, human approval and green checks cannot be relaxed by any rule.

## Consequences

A task that was merged on a commit nobody recorded checks for now waits. The reason says so.
