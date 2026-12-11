import { newId } from '@shared/domain-helpers'
import type { Factory } from '@shared/domain'

/** An empty factory: the steps come from a proposal, a template or are added by hand. Relative imports only (tested). */
export function blankFactory(identity: { name?: string; description?: string } = {}): Factory {
  const now = Date.now()
  return {
    id: newId('factory'),
    name: identity.name ?? 'New factory',
    description: identity.description ?? '',
    inputHint: 'Describe the task…',
    context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
    steps: [],
    createdAt: now,
    updatedAt: now,
    pinned: false
  }
}
