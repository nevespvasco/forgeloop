const KEY = 'forgeloop.home.project'

/** The project the Home composer used last. Per viewer and best effort: blocked storage just means no memory. */
export function rememberedProject(): string | undefined {
  try {
    return window.localStorage.getItem(KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function rememberProject(projectId: string): void {
  try {
    window.localStorage.setItem(KEY, projectId)
  } catch {
    // A private window or blocked storage: the choice just is not remembered.
  }
}
