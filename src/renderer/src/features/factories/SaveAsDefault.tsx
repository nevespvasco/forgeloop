import { DEFAULTS_SECTION_LABEL, matchesDefaults, sectionValue, withSection, type DefaultsSection } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

/**
 * "Use for new factories", next to a choice people tend to repeat. It remembers this factory's value for the section;
 * new factories then start with it. When it is already what is remembered it says so instead. The same values can be
 * edited in Settings → New factories.
 */
export function SaveAsDefault({ factory, section }: { factory: Factory; section: DefaultsSection }) {
  const defaults = useCatalog((s) => s.settings.data?.factoryDefaults)
  const loaded = useCatalog((s) => s.settings.data !== null)
  if (!loaded) return null
  const label = DEFAULTS_SECTION_LABEL[section]

  if (matchesDefaults(factory, defaults, section)) {
    const remembered = Object.values(sectionValue(section, defaults ?? {})).some((v) => v !== undefined)
    return remembered ? (
      <span className="default-flag" role="status">
        <Icon name="check" size={12} /> Your default for new factories
      </span>
    ) : null
  }

  // A factory with nothing chosen for this part removes what was remembered.
  const clears = Object.values(sectionValue(section, factory)).every((v) => v === undefined)
  const save = async (): Promise<void> => {
    try {
      await saveSettings({ factoryDefaults: withSection(defaults, section, factory) })
      toast.success(clears ? `Cleared the default ${label}` : `New factories will start with this ${label}`)
    } catch (error) {
      toast.error('Could not save the default', errorMessage(error))
    }
  }
  return (
    <Button size="sm" variant="ghost" onClick={() => void save()}>
      {clears ? 'Clear the default for new factories' : 'Use for new factories'}
    </Button>
  )
}
