import { DEFAULTS_SECTION_LABEL, matchesDefaults, sectionValue, withSection, type DefaultsSection } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Tooltip } from '@/components/Tooltip'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

/**
 * "Use as default for new factories", a button next to a choice people tend to repeat. It remembers this factory's value for the section;
 * new factories then start with it. When it is already what is remembered it says so instead. The same values can be
 * edited in Settings → New factories.
 */
export function SaveAsDefault({ factory, section }: { factory: Factory; section: DefaultsSection }) {
  const defaults = useCatalog((s) => s.settings.data?.factoryDefaults)
  const loaded = useCatalog((s) => s.settings.data !== null)
  if (!loaded) return null
  const label = DEFAULTS_SECTION_LABEL[section]

  const isDefault = matchesDefaults(factory, defaults, section)
  const remembered = Object.values(sectionValue(section, defaults ?? {})).some((v) => v !== undefined)
  // Already what is remembered: show it as a switched-on button that clears it. Nothing remembered and nothing chosen: no button.
  if (isDefault && !remembered) return null

  // A factory with nothing chosen for this part removes what was remembered.
  const clears = !isDefault && Object.values(sectionValue(section, factory)).every((v) => v === undefined)
  const save = async (): Promise<void> => {
    try {
      await saveSettings({ factoryDefaults: isDefault ? withSection(defaults, section, {}) : withSection(defaults, section, factory) })
      toast.success(isDefault || clears ? `Cleared the default ${label}` : `New factories will start with this ${label}`)
    } catch (error) {
      toast.error('Could not save the default', errorMessage(error))
    }
  }
  const tip = isDefault
    ? `New factories already start with this ${label}. Click to stop using it as the default.`
    : clears
      ? `Stop remembering a ${label} for new factories.`
      : `Remember this ${label} so every new factory starts with it. You can change it later in Settings → New factories.`
  return (
    <Tooltip label={tip} side="top">
      <Button size="sm" variant="secondary" icon={isDefault ? 'check' : 'bookmark'} className="default-action" aria-pressed={isDefault} onClick={() => void save()}>
        {isDefault ? 'Default for new factories' : clears ? 'Clear the default' : 'Use as default for new factories'}
      </Button>
    </Tooltip>
  )
}
