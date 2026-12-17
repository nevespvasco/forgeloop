# ADR-0144: Route steps choose the next step

* Status: Accepted
* Date: 2026-12-17
* Amends: [ADR-0007](0007-sequential-engine-gates-loops.md), [ADR-0012](0012-parallel-and-conditional-steps.md)

## Context

A factory is a list. A `when` condition can only leave one step out, so a flow cannot say "after the triage, go to the spec, to the
implementation or straight to an answer", nor "the review asked for changes: back to the spec". People built that with several
conditional steps that each repeated the same test, and could not go back at all. A general graph with edges was rejected in ADR-0007
and ADR-0012 because it costs the simple list, its export and its drawing.

## Decision

* A new step kind, **`route`**, with no model and no prompt: `routes` (at most 8, in order, each `{ to, when? }`), `otherwise` and
  `maxVisits`. The first route whose condition holds is taken; a route without `when` is always taken; with none taken the run goes to
  `otherwise`, or to the next step.
* A route only names **siblings**: a step in the same list (the factory's top level, or the same loop or for-each body), or `end`. Never a
  step inside or outside a loop, a parallel group or a for-each, and never itself. A route is refused inside a parallel group, whose
  children have no order. `shared/route-helpers.ts` (pure) holds the rules for the editor; the engine fails with fixed words on a target
  that is not a sibling.
* Conditions are the existing ones (`contains`, `not-contains`, `matches`, `judged`). A judged route in doubt asks a person ("Go to …?")
  through the `condition` gate (ADR-0066); with nobody there it is not taken. A model never names the next step in free text.
* Going forward records the steps in between as **skipped**, with the route's name. Going **back** is allowed `maxVisits` times per route
  and target (default 2, at most 5); past it the run fails: `"<route>" sent the run back to "<step>" more than N times.` The budget
  still applies to every pass.
* A step reached again gets its own path: `spec`, `spec@2`, `spec@3`. `{{steps.spec.output}}` is its last visit; earlier ones stay in the
  event log. The timeline follows the order the run went.
* The route's record keeps where it went (`StepRun.routedTo`). A **resume** copies it and follows the same way instead of deciding again
  (the triage's answer may differ the second time); a later visit that stopped is where the Resume button says the run goes on.
* The cache look-ahead (ADR-0070) stops at a route: the next planned call may not come.
* The planner does not propose routes yet; they are added in the editor.

## Consequences

* Branching and bounded back-edges without a graph engine: the flow is still a list, saved and exported the same way (additive optional
  fields, no `SCHEMA_VERSION` bump), and loops and groups still do not nest.
* A path may now end in `@n`; code that reads paths must not assume a top-level path is a bare id.
* Tested in `tests/engine-route.test.ts` (choice, otherwise, end, going back to the limit, judged doubt with and without a person, resume)
  and `tests/renderer-lib.test.ts` (timeline order).

## Alternatives considered

* **A general graph with edges on every step**: rejected again for the reasons in ADR-0007.
* **The model writing the name of the next step**: model output is hostile; a condition the app evaluates, or a person, decides.
* **Unlimited going back**: a review and a spec that disagree would loop until the budget ran out.
