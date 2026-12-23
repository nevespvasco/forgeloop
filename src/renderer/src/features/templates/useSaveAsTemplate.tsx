import { useState, type ReactNode } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { toast } from '@/state/toasts'
import { TemplateDetailsDialog } from './TemplateDetailsDialog'

/** "Save as template…" for a factory: `start(factory)` opens the dialog, `dialog` must be rendered once by the caller. */
export function useSaveAsTemplate(): { start(factory: Factory): void; dialog: ReactNode } {
  const [factory, setFactory] = useState<Factory | null>(null)
  const dialog = (
    <TemplateDetailsDialog
      open={factory !== null}
      title="Save as template"
      description="Keeps the steps, roles, models, skills and file choices. The project folder, command trust, schedule and budget are not saved, so every factory made from it starts untrusted."
      confirmLabel="Save template"
      initial={{ name: factory?.name ?? '', description: factory?.description ?? '', category: 'build' }}
      onSubmit={async (details) => {
        if (!factory) return
        const saved = await api.templates.saveFromFactory(factory.id, details)
        toast.success('Template saved', saved.name)
      }}
      onClose={() => setFactory(null)}
    />
  )
  return { start: setFactory, dialog }
}
