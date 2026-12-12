# ADR-0099: Cost: sizing, a global evaluation and a reserve in the allowance window

* Status: Proposed
* Date: 2026-12-12

## Context

The edition must be high quality and cheap, and must not run past what a window allows.

## Decision

* TypeSafe gives each task a **size** (S, M, L, XL; without it, L). The app turns it into the fraction of the window that tasks of that size used **on this machine**, measured before and after each task, and starts from conservative figures.
* **One global evaluation** picks the batch that fits: it follows the source's priority, skips a task that does not fit and takes a smaller one that does, and never starts a task that by the projection will not finish in the window. When the batch is done it evaluates again; when nothing fits it waits for the reset.
* A **reserve** (20% by default) is kept for fixes and review comments of pull requests already open, which come before new tasks. A task that overruns pauses and resumes when the window resets.
* The Work screen shows the projection.

## Consequences

Spending is predictable and a window is never exhausted by new work while a pull request is waiting for a fix.

See ADR-0093 for the edition this belongs to.
