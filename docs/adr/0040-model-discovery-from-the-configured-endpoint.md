# ADR-0040: Model discovery from the configured endpoint

* Status: Accepted
* Date: 2026-12-05

## Context

Every model picker showed `ProviderConfig.models`, a list saved with the provider. Presets ship it filled, but a
local server such as Ollama ships it empty, so nothing was offered anywhere, the Test connection field could not be
chosen from and, with no default model, a test failed with "has no model selected". The user had to know and type
the exact model names installed on their machine.

## Decision

* A provider may implement `listModels(signal)`: `GET {baseUrl}/models` for OpenAI-compatible servers (Ollama's
  `/v1/models` included) and `GET /v1/models` for the Anthropic API. The key is sent only if one is stored; a server
  that needs none is asked without one.
* `ProviderRegistry.listModels(id)` is the one entry point (`providers.listModels` on the bridge). It never throws
  for an endpoint that cannot answer: it returns the saved list, `source: 'stored'` and a readable reason. CLI
  providers have no endpoint and return their saved list. A provider that requires a key and has none is not asked.
* The call goes only to the endpoint the user configured, with a 10 s timeout, and runs only when the UI shows a
  model field or the user presses Refresh. Nothing polls and nothing is sent but the request for the list.
* Ids from the network are untrusted: strings of 1 to 200 printable characters, de-duplicated, at most 500, from a
  body of at most 2 MB. Errors go through the same mapping as `generate`, so a key never appears in a message.
* The renderer caches a listing per provider (endpoint and key state are part of the key) for a minute and merges it
  with the saved suggestions. Free text is still always accepted.

## Consequences

* Ollama and other local servers work in every model picker with no setup, and the Test connection field starts
  from the first model the server reports.
* Detection reads the saved provider, so an unsaved Base URL is not asked until it is saved.
* Tested in `tests/model-discovery.test.ts` and in the e2e run against a local fake server.

## Alternatives considered

* **Ollama's native `/api/tags`**: richer, but a second code path for one server. `/v1/models` is shared by every
  compatible server.
* **Ask on every keystroke or in the background**: more requests than the network rule allows for no gain.
