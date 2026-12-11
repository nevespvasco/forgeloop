# ADR-0083: Linear as a work source and Slack as a publish target

* Status: Accepted
* Date: 2026-12-10

## Context

The Integrations page already listed Linear and Slack as planned. Linear fits the shape of GitHub issues and Notion pages (a
person's own list of work, one API host, a personal key). Slack fits as a place to send a result. Other services seen in
comparable products (marketing, payments, analytics, calendars, automation hubs) do not belong to a developer's run loop and
would need OAuth or wide scopes, which ADR-0016 rejected.

## Decision

* **Linear** (`integrations.linear`): off by default; the personal API key lives in the secret store under `integration:linear`.
  Everything goes through `ApiHttp` to one validated https host (`api.linear.app`). Issues assigned to the key's owner (not
  completed or cancelled, optionally limited to team keys) are work items `{source:'linear', id:'ENG-123'}`. A run can comment
  on its issue through the usual preview, digest and confirm. Identifiers, team keys and bodies travel as GraphQL variables, never
  inside query text; every answer is parsed with a schema; the key is scrubbed from errors, including GraphQL `errors` in a 200 answer.
* **Slack** (`integrations.slack`): off by default and a **publish target only**; nothing is ever read from Slack. The
  secret is an incoming-webhook URL under `integration:slack`. It must match the one shape Slack issues
  (`https://hooks.slack.com/services/…`), checked when saved and again before every post, and it is scrubbed from errors.
  The text is re-derived from the stored run, capped, converted to Slack markup with `&`, `<` and `>` escaped, so model output
  cannot form a link or a channel or user mention. Link previews are off.
* Both add a host to the network invariant only when the user switches them on. No background polling, no automatic writes.
* GitLab and Jira remain planned. Figma, Google Drive, Calendar and Analytics, HubSpot, Stripe and Zapier are not planned.

## Consequences

* Two more members in the closed unions (`IntegrationKind`, `WorkItemRef`, `PublishTarget`, `ApiHttp` service); the compiler
  lists every place that must change.
* `SlackClient.whoami` cannot prove a webhook without posting, so *Test connection* checks the format and says so.
* The Integrations page is grouped by purpose: Work sources, Publish to, Judgments, Planned.
* Tested in `tests/linear.test.ts`, `tests/slack.test.ts`, `tests/integrations-linear-slack-service.test.ts`,
  `tests/renderer-work.test.ts` and `tests/renderer-settings-ui.test.ts`.

## Alternatives considered

* **A generic MCP client** to reach many services at once. Reverses a stated non-goal and needs its own security decision.
* **A Slack bot or OAuth app** to read channels. Needs a hosted callback and wide scopes; reading is not needed to publish.
* **Linear OAuth.** Needs a redirect target; a personal key is enough for one person's local app.
