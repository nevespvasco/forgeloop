import type { ProviderView } from '@shared/domain'
import type { StepModelRow } from '../../../lib/modelStrategy'

export interface ProviderNote {
  providerId: string
  text: string
  /** The choice above changes nothing for this provider until its settings do. */
  ignored: boolean
}

/** Whether a command is ever told the model: a flag for it, or `{model}` in its arguments. */
const takesModel = (provider: Pick<ProviderView, 'args' | 'modelFlag'>): boolean => Boolean(provider.modelFlag?.trim()) || (provider.args ?? []).some((arg) => arg.includes('{model}'))

/**
 * What choosing a model means for the providers this factory's steps really use that are programs on this computer: they have a model of
 * their own, and are only asked for another. A provider reached through an API needs no note: it runs what the table says.
 */
export function providerNotes(rows: readonly Pick<StepModelRow, 'resolution'>[], providers: readonly ProviderView[]): ProviderNote[] {
  const ids = [...new Set(rows.map((row) => row.resolution.providerId).filter((id): id is string => !!id))]
  return ids.flatMap((id): ProviderNote[] => {
    const provider = providers.find((p) => p.id === id)
    if (provider?.kind === 'acp') return [{ providerId: id, ignored: false, text: `${provider.name} is an agent with its own models. It is asked for the model or the level of each step, and keeps its own when it does not offer that.` }]
    if (provider?.kind !== 'cli') return []
    if (takesModel(provider)) return [{ providerId: id, ignored: false, text: `${provider.name} is a program on this computer. It is told the model of each step, and uses its own where the table says “provider default”.` }]
    return [{ providerId: id, ignored: true, text: `${provider.name} is a program on this computer and its settings have no model option, so it always uses its own model. Levels change nothing for it.` }]
  })
}

/** The shared explanations still say "tier" and repeat the level in brackets; the screens say "level" and show it in its own column. */
export function levelWords(reason: string): string {
  const text = reason
    .replace(/ \([^()]*(?:usual for this kind|escalated by the loop)[^()]*\)$/, '')
    .replace('; model from ', ', ')
    .replace(/\btiers\b/g, 'levels')
    .replace(/\btier\b/g, 'level')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
