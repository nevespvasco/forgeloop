# ADR-0087: The first page is a conversation that drafts a factory

* Status: Accepted, amends [ADR-0082](0082-home-composer-drafts-a-factory-for-review.md)
* Date: 2026-12-11

## Context

Forgeloop opened on the list of factories. A new user saw an empty list and had to find *New factory*, pick a way
to start (ADR-0047) and fill in a dialog before seeing what a factory looks like. The planner that drafts a setup
from a sentence already exists (`planner.proposeSetup`, ADR-0043), but it sat behind a dialog and answered once.

## Decision

*Amends [ADR-0082](0082-home-composer-drafts-a-factory-for-review.md), which was decided on a separate branch:* the
one-shot composer and its review dialog become this conversation. Everything else ADR-0082 put on Home stays: *Needs you*
(decisions and autopilot tasks), recent runs and recent factories sit below the conversation until the first message, the
setup card takes the conversation's place while no provider works, the last project is remembered, and a follow-up's
*Draft a factory* fills the composer and picks its project.

- **Home is the first page** (`#/`, sidebar *Home*, `Mod+9`). It holds a composer, the project to draft in, and
  examples. The factory list stays at `#/factories`.
- **The conversation refines a draft.** Each message is sent to the same planner with the whole conversation
  folded into one brief: the first request, then "changes asked for after the first draft" in order. The reply is a
  proposal card (name, steps, strategy, skills). Replying changes it; *Create factory* saves it and opens its
  steps.
- **Nothing is stored until Create.** The conversation lives only in the page's state. There is no new IPC, storage
  or core change. The page caps the brief at 8,000 characters; past that the oldest changes are dropped first.
- **The page is built from the kit** (composer, cards, badges), in Forgeloop's colours (ADR-0086). The chat logic
  (`lib/homeChat.ts`) and the factory it makes from a proposal are pure and covered by `renderer-home-chat.test.ts`.

## Consequences

- The most common first action needs no dialog, and a draft can be corrected in plain words.
- *New factory* in the sidebar and the AI setup dialog remain for people who want to choose a template or start blank.
- A draft is lost when the page is left: this is deliberate (it is not a saved thing yet) and the proposal card says
  so.
- The planner is asked again for every message, so each reply costs one planner call.

## Alternatives considered

- *A chat that edits the saved factory.* Needs a stored conversation and tools to change a factory; much larger and
  ADR-0047 wants one way to change a setup.
- *Keeping the factory list as the first page.* Leaves the empty first run as it was.
