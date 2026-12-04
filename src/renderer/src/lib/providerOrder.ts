/** Enabled providers first, then the disabled ones; each group keeps the order the store gave it. */
export const orderProviders = <T extends { enabled: boolean }>(providers: readonly T[]): T[] => [
  ...providers.filter((p) => p.enabled),
  ...providers.filter((p) => !p.enabled)
]
