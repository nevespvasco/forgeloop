# ADR-0022: Following pull request checks and proposing fixes (opt-in polling, bounded, proposals only)

* Status: Accepted
* Date: 2026-12-03
* Amends [ADR-0016](0016-github-and-notion-integrations.md) ("no polling in the background") and takes a first step on
  what [docs/roadmap-gaps.md](../roadmap-gaps.md) lists as later ("runs started by external events")

## Context

The useful moment to act on CI is when it turns red, which nobody is watching for. There is no server, so no webhooks.
Two things in ADR-0016 stand in the way: it promised no polling, and it excluded starting runs unattended from text
written by other people, because that is a prompt-injection path with nobody watching. Failure logs are exactly such
text: whoever controls a workflow, a dependency or a test can print anything into them.

## Decision

**Polling, narrowly.** A watcher (`core/integrations/ci-watch.ts`, same shape as the scheduler, ADR-0013) polls GitHub
only while the app is open, only for pull requests the user chose to follow, and only when *Settings → Integrations →
GitHub → Follow pull request checks* is on (default off). It checks every 30 s which watch is due: a running pipeline
every minute, a settled one every five, with doubling back-off to 15 minutes after errors (auth and rate-limit errors go
straight to 15 minutes). Requests are conditional (`If-None-Match`): a 304 costs no rate limit. At most 20 watches. A merged or closed
pull request is dropped. All traffic still goes through `ApiHttp`.

**Reading.** `getPrStatus` returns the head SHA, the head branch and repository, the check runs (or commit statuses
for CI systems that do not use check runs) and a verdict. A cancelled run or one waiting for approval is *not* a failure
a patch can fix: it counts as pending.

**Proposing a fix is a second, separate switch**, off by default, and it takes three opt-ins: *Allow fixing failing
checks* in Settings, *Propose a fix when checks fail* on the watch, and a fix workflow chosen by the user (made from the
`ci-fix` template).

1. It waits until nothing is still running, so one run sees every failure of a commit.
2. It starts **at most one run per head SHA**: `requestId = ci-fix:<repo>#<n>:<headSha>` (lower-case; a digest replaces
   the repository name when the id would exceed the 100 characters `requestId` allows). The watch also keeps the SHAs it
   used, so it holds across restarts even if the run index were lost (ADR-0017 covers the rest).
3. **Attempts are bounded per pull request** (`maxAttempts`, default 2, at most 5, counted over the life of the watch,
   not reset when the build turns green, so a flaky fix-fail-fix loop ends).
4. The run is an ordinary run: it **counts against `dailyBudgetUsd`** (ADR-0017). A refusal is shown on the watch and
   uses no attempt.
5. **Command steps and `trustCommands` are untouched** (ADR-0010). The shipped `ci-fix` template has no command step;
   one the user adds still pauses for approval unless the factory is trusted.
6. **The run only proposes.** Its `fix` step has an `after` gate. Files are applied, committed and pushed only through
   the existing confirmed actions (ADR-0009, ADR-0014, [ADR-0021](0021-pushing-a-fix-to-the-pull-request-branch.md)).
   Nothing is written to GitHub by a watch.

**Logs are hostile** (`core/integrations/ci-logs.ts`). They are fetched for at most six failed checks; control and bidi
characters and ANSI codes are removed; secrets are scrubbed (token shapes, `Authorization` headers, URL credentials,
`name=value` secrets, private keys, the configured token) **before** the tail is cut, so a secret split by the cut
cannot survive as a fragment; `{{` is defused; only the last 12 000 characters of each log (40 000 in total) are kept;
the report opens by saying it is untrusted and puts each log in a fence longer than any backtick run inside it. The
report is the run's `input` (rendered as one value, never re-expanded) and is never part of a command.
GitHub serves job logs from another host: the redirect is not followed by the API client, which would forward the token.
It is fetched by a second `ApiHttp` with no credentials, only from `*.githubusercontent.com`, `*.blob.core.windows.net`
or the API's own origin, and a `Range` header asks for the tail. A check that is not an Actions job falls back to the
text the check itself reported.

## Consequences

* The app now makes background requests, but only after two explicit choices, only while open, and only to the GitHub
  host already configured. `AGENTS.md`, the README and the Settings text say so.
* An attacker who controls a followed pull request's CI output can still influence what the model *proposes*. The
  protection is that nothing is applied, committed or pushed without a person, that logs are capped and scrubbed, that
  the loop is bounded in attempts and money, and that the prompt says what the text is. It is not a guarantee against a
  persuasive bad suggestion: read what you approve.
* Fix runs for a PR that nobody opens wait at their gate. That is intended; they are visible in History with the
  "Failing checks" badge.
* Not done: webhooks, polling issues or review requests to start runs, fixing without the approval gate, checking out
  the branch for the user (the factory's project folder must already be on the pull request's branch).
* Tested with fake servers and fake time: `tests/ci-watch.test.ts` (intervals, ETag and 304, back-off, retry after a
  failed hook, red once per commit), `tests/ci-fix.test.ts` (policy, request id, attempt cap, refused starts),
  `tests/ci-logs.test.ts` (scrubbing, cap, fences), `tests/ci-integration.test.ts` (through the service layer against a fake
  GitHub with ETags and a second log host) and `e2e/smoke.mjs`. Not tested against the real GitHub.

## Alternatives considered

* **Webhooks through a relay**: lower latency, but a hosted service, an account and a public endpoint. Rejected (local-first).
* **`gh run watch` / the `gh` CLI for status**: depends on the CLI and its output format; the REST API supports ETags.
* **Automatic apply, commit and push on green verification**: fastest, and exactly the unattended write ADR-0016 ruled out.
* **Starting a fix run per failed check**: more parallelism, more cost, and conflicting patches.
