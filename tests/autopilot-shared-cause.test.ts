import { describe, expect, it } from 'vitest'
import { createHolds, HOLD_RETRY_MS, runFailureCause, startFailureCause } from '@autopilot/shared/shared-cause'

describe('a failure every task shares (ADR-0174)', () => {
  it('knows a provider or a daily limit from the words of the failure', () => {
    for (const message of [
      'Claude CLI reported an error: Invalid API key · Please run /login',
      'Claude CLI reported an error: Claude usage limit reached',
      'Claude CLI exited with code 1:\ngetaddrinfo ENOTFOUND api.example.com',
      'Anthropic rejected the credentials (HTTP 401). Check the API key in Settings.',
      'Could not reach Ollama: fetch failed',
      "Today's budget of $5.00 is used up ($5.10 used). Raise it in Settings → Providers, or try again tomorrow."
    ])
      expect(runFailureCause(message), message).toBe('app')
  })

  it('leaves a task with its own failure', () => {
    for (const message of [
      'Verification did not pass: Project checks still failing after 3 rounds.',
      'The command timed out: the network test in the project failed with ECONNREFUSED',
      'Claude CLI exited with code 1',
      'Budget exceeded: 5 of 4 tokens'
    ])
      expect(runFailureCause(message), message).toBeUndefined()
  })

  it('holds the project for its setup and the whole app for the provider', () => {
    expect(startFailureCause('config', 'Missing environment keys: API_KEY.')).toBe('project')
    expect(startFailureCause('network', 'offline')).toBe('app')
    expect(startFailureCause('invalid', 'Another branch already names this task.')).toBeUndefined()
  })

  it('tries again after a while, and at once when a person asks', () => {
    let now = 0
    const holds = createHolds(() => now)
    holds.set('project', 'p1', 'no key')
    expect([holds.of('p1'), holds.of('p2')]).toEqual(['no key', undefined])
    holds.set('app', 'p1', 'logged out')
    expect(holds.of('p2')).toBe('logged out')
    now = HOLD_RETRY_MS
    expect(holds.of('p1')).toBeUndefined()
    holds.set('app', 'p1', 'logged out')
    holds.clear()
    expect(holds.of('p1')).toBeUndefined()
  })
})
