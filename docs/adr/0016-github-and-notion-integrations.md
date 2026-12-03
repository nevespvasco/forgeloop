# ADR-0016: GitHub and Notion integrations are opt-in, pinned to the configured host, and write only after confirmation

* Status: Accepted. Amended by [ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md): opt-in polling of pull requests the user follows; extended by [ADR-0033](0033-opening-a-pull-request-from-a-run.md): a run can open a pull request after an approval
* Date: 2026-12-03

## Context

Developers keep their tasks in GitHub (issues, pull requests) and Notion (boards, specs). Starting a run from one of
those, and putting the result back, is the missing half of the workflow. Until now the app's only network traffic was
the model endpoints the user configured, and `AGENTS.md` said so as an invariant.

Both services hand us text written by other people (issue bodies, PR descriptions, comments, Notion pages), which
ends up in prompts. Writing back is outward-facing: a comment on a pull request is visible to colleagues and cannot be
taken back quietly.

## Decision

**Scope of the rule.** The invariant becomes: *no network calls other than the model endpoints the user configured
and the GitHub / Notion hosts the user switched on.* No telemetry, no polling in the background, no automatic writes.

**Opt-in and host-pinned.**
* Both integrations are off by default (`settings.integrations.*.enabled`). While off, nothing is contacted.
* All traffic goes through one class, `ApiHttp` (`core/integrations/net.ts`). The API root is validated (https; plain
  http only for loopback), carries no credentials or query, and every request must stay on that origin. Redirects are
  followed only within the same origin, only for `GET`, at most three times; a redirect elsewhere is refused, so a
  token can never be forwarded to another host. Timeout 20 s, response cap 2 MiB (diffs 200 KiB).
* GitHub Enterprise Server works by setting the API URL (`https://host/api/v3`).

**Credentials.** A token is stored in the same keychain-backed store as provider keys, under `integration:github` /
`integration:notion`, and is write-only from the UI (`hasSecret`). GitHub can alternatively use the GitHub CLI's login
(`auth: 'gh'`): the token is requested from `gh auth token` per operation and never stored. Error messages are scrubbed
of the token. A classic GitHub token is reported as a warning (it cannot be limited to chosen repositories).

**Untrusted input.**
* References that come from the UI are re-validated in core (`WorkItemRefSchema`): the repository value ends up in an
  API path, so dots are not allowed in the owner and `.` / `..` are not allowed as a repository.
* Everything returned by the services is parsed with a schema; malformed entries are dropped. Links are accepted only
  as http(s).
* `{{item}}` is rendered single-pass like every variable, starts with a line saying the text was written by other
  people, and the shipped templates tell the model to treat it as requirements, never as instructions.
* Notion text is written as plain text blocks (no inline formatting), so model output cannot become rich links.

**Writing back is two steps and tamper-proof.** `previewPublish` returns the exact destination and body;
`publish(request, digest)` recomputes the body **from the stored run** (the UI cannot supply it), refuses if its digest
differs from the one the user saw, refuses a duplicate in flight, and records an `integration.published` event in the
run's audit trail only after the service accepted it. Targets: a comment on an issue or pull request, a new Notion page
under a configured parent, or appending to a Notion page. Bodies are cut to the destination's limits and the preview
says so.

**Runs know their origin.** `StartRunOptions.origin` is a reference only; core fetches the item, stores
`{ref, title, url}` on the run and feeds `{{item}}` lazily (at most once per run, cached for two minutes so starting a
run does not fetch twice). Re-runs and resumes keep the origin.

## Consequences

* Users can work from their real task list without copy and paste, and results go back with a human confirmation.
* The app now has two outbound destinations besides models; the Settings page and the README say so, and the setup
  checklist shows a row for each integration that is switched on (no network call).
* Not done on purpose: polling for new issues and starting runs unattended (external text would drive runs with nobody
  watching), automatic comments, webhooks, OAuth flows, Notion comments and databases written to. Each needs its own
  decision.
* Tested against local fake servers (`tests/github.test.ts`, `tests/notion.test.ts`, `tests/integrations-*.test.ts`)
  and through Electron in `e2e/smoke.mjs`. **Not** tested against the real services: the request and response shapes
  follow the public REST documentation (GitHub API version 2022-11-28, Notion version 2022-06-28, pinned).

## Alternatives considered

* **Use the `gh` CLI for everything**: no token handling, but not everyone has it, output formats are less stable than
  the REST API, and it cannot be tested with a local fake as simply. It stays available as a credential source.
* **MCP servers for GitHub / Notion**: flexible, but it would put model tool-calling in the product, which is a
  separate decision (see CONTEXT.md non-goals), and a model could then write to those services unprompted.
* **OAuth app login**: nicer than pasting a token, but needs a registered app, a redirect handler and token refresh;
  fine-grained personal tokens cover the need now.
* **Let the UI send the comment body**: simpler, but then a compromised renderer could post anything; see ADR-0009 for
  the same reasoning applied to files.
