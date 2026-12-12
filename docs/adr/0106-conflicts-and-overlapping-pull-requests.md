# ADR-0106: Conflicts with the integration branch, and pull requests that overlap

* Status: Proposed
* Date: 2026-12-12

## Context

A pull request that conflicted with the integration branch only waited. With more than one active task, two pull requests can also change
the same files.

## Decision

* On a conflict the app **merges** the integration branch into the task branch in the task's worktree (`gitMergeBase`: fetch of the
  project's own remote, `merge --no-ff`, no hooks). It never rebases and never force-pushes, so the push stays a plain one. A merge that
  conflicts is aborted completely, and the task is blocked naming the files for a person to resolve.
* After a clean merge a run checks the change again, with the task's verification, and its push is the merge commit. It counts as one
  attempt, like any fix.
* A pull request whose changed paths overlap those of an **older** open pull request of the same project waits for it, and says which.
  The comparison is on path sets only.
