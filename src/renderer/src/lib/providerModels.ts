/** Detected models first (they are what the endpoint really serves), then any saved suggestions not already listed. */
export function mergeModels(detected: readonly string[], stored: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of [...detected, ...stored]) {
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/** What a cached listing is keyed on: changing the endpoint, the key rule or the key itself asks again. */
export function modelListKey(p: { id: string; baseUrl?: string; requiresKey: boolean; hasSecret?: boolean }): string {
  return [p.id, p.baseUrl ?? '', p.requiresKey ? 'key' : 'nokey', p.hasSecret ? 'secret' : 'nosecret'].join('|')
}
