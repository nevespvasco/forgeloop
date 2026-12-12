// Zod-free, shared by both apps: what to try next when a provider test fails.

/** A next step for a failed "Test connection", chosen from what the message says. Empty when there is nothing safe to suggest. */
export function testFailureHint(message: string): string | undefined {
  if (/no api key/i.test(message)) return 'Paste the key in the API key section above, then test again.'
  if (/was not found|not found on/i.test(message)) return 'Install the command and log in once in a terminal, or set its full path under Command line details.'
  if (/could not reach|ECONNREFUSED|fetch failed/i.test(message)) return 'Check the Base URL, and that a local server (for example Ollama) is running.'
  if (/401|403|unauthori[sz]ed|invalid.*key/i.test(message)) return 'The service refused the key. Check it was copied completely and belongs to this service.'
  return undefined
}
