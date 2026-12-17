import { useState } from 'react'
import type { TemplateUpdate } from '@shared/template-updates'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Icon } from '@/components/Icon'
import { confirm } from '@/state/confirm'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import type { FactoryDraft } from '../useFactoryDraft'

const list = (titles: readonly string[]): string => (titles.length > 4 ? `${titles.slice(0, 4).join(', ')} and ${titles.length - 4} more` : titles.join(', '))

/** What the new version would do, in a sentence per kind of change. */
export function describeTemplateUpdate(u: TemplateUpdate): string[] {
  return [
    u.added.length ? `Adds ${list(u.added)}.` : '',
    u.removed.length ? `Removes ${list(u.removed)}.` : '',
    u.changed.length ? `Changes ${list(u.changed)}.` : '',
    u.models ? 'Picks models differently.' : '',
    u.commands ? 'It runs command or device steps you have not approved here, so commands will ask before they run again.' : '',
    !u.added.length && !u.removed.length && !u.changed.length && !u.models ? 'The steps read the same; small details changed.' : ''
  ].filter(Boolean)
}

/**
 * "Your template has a newer version" (ADR-0149). Nothing is applied by itself: Apply replaces the steps and model choices after a
 * confirmation, and keeps trust, the policy, the budget, the schedule, the project, roles and scorers.
 */
export function TemplateUpdateNotice({ draft }: { draft: FactoryDraft }) {
  const factory = draft.factory
  const { data, reload } = useAsync(() => (factory?.templateId ? api.factories.templateUpdate(factory.id) : Promise.resolve(null)), [factory?.id, factory?.templateId, factory?.templateVersion])
  const [busy, setBusy] = useState(false)
  const [hidden, setHidden] = useState<number>()
  if (!factory || !data || hidden === data.to) return null
  const lines = describeTemplateUpdate(data)

  const apply = async (): Promise<void> => {
    const ok = await confirm({
      title: `Update to version ${data.to} of “${data.templateName}”?`,
      message: `${lines.join(' ')} Your steps are replaced by the template’s; edits you made to them are kept in the version history. The autonomy policy, the budget, the schedule, the project, roles and scorers stay as they are${data.commands ? '' : ', and so does command trust'}.`,
      confirmLabel: 'Update the steps'
    })
    if (!ok) return
    setBusy(true)
    try {
      await draft.saveNow()
      useCatalog.getState().upsertFactory(await api.factories.applyTemplateUpdate(factory.id, data.to))
      draft.reload()
      toast.success('Steps updated from the template')
    } catch (e) {
      toast.error('Could not update from the template', errorMessage(e))
      reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Callout tone="info" icon={<Icon name="refresh" size={16} />} title={`“${data.templateName}” has a newer version (${data.from} → ${data.to})`}>
      <p>{lines.join(' ')}</p>
      <div className="template-update__actions">
        <Button size="sm" onClick={() => setHidden(data.to)}>Not now</Button>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void apply()}>
          Update the steps…
        </Button>
      </div>
    </Callout>
  )
}
