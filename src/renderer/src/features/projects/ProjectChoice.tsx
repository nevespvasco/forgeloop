import { Icon } from '@/components/Icon'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import { useCatalog } from '@/state/catalog'
import './projects.css'

/**
 * A factory shows nothing about its project (ADR-0046): it is chosen when the factory is created and settled from then on. This
 * only appears when the factory's project is gone.
 */
export function MissingProjectNotice({ draft }: { draft: FactoryDraft }) {
  const { factory } = draft
  const exists = useCatalog((s) => s.projects.data.some((p) => p.id === factory?.projectId))
  if (!factory) return null

  if (!exists) {
    return (
      <div className="callout callout--warning" role="alert">
        <Icon name="alert" size={16} />
        <div className="callout__body">The project of this factory is gone. Delete the factory, or restore the project if it was archived.</div>
      </div>
    )
  }
  return null
}
