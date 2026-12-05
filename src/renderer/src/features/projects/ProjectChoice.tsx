import { Icon } from '@/components/Icon'
import { ChooseProjectStep } from '@/features/factories/ChooseProjectStep'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import { useCatalog } from '@/state/catalog'
import './projects.css'

/**
 * A factory shows nothing about its project (ADR-0046): it is chosen when the factory is created and settled from then on. This
 * only appears when something is wrong: a factory left without a project by an older version is asked for one, once, and a
 * factory whose project is gone says so.
 */
export function MissingProjectNotice({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const exists = useCatalog((s) => s.projects.data.some((p) => p.id === factory?.projectId))
  if (!factory) return null

  if (!factory.projectId) {
    return (
      <section className="card" aria-labelledby="basics-project-heading">
        <h3 id="basics-project-heading" className="design__heading">Choose a project</h3>
        <p className="muted">This factory has no project yet. Every factory belongs to one, and the choice is final.</p>
        <ChooseProjectStep
          autoFocusFilter={false}
          onPick={(picked) => {
            update((f) => ({ ...f, projectId: picked.id }))
            // Saved right away: a run started next reads the stored factory, not this draft.
            void draft.saveNow()
          }}
        />
      </section>
    )
  }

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
