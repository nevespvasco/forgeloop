import type { SavedPreset } from '@shared/domain'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import { presetKindTiers } from '@shared/model-presets'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'

/** "Plan Most capable · Generate Balanced…": the tier each kind of step gets from a preset (built-in id or saved). */
export function describePresetTiers(id: string, saved: readonly SavedPreset[] | undefined): string {
  const tiers = presetKindTiers(id, saved)
  return MODEL_STEP_KINDS.map((kind) => `${KIND_META[kind].label} ${tierOptionLabel(tiers[kind]).toLowerCase()}`).join(' · ')
}
