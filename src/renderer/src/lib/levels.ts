import { modelLevels, type ModelLevel } from '@shared/domain-helpers'

/**
 * The levels (ADR-0060) for code that has no React hook to ask: labels in plain functions, summaries, the plan of models.
 * The catalog store registers where the saved levels live, so this never imports the store itself (the pure renderer
 * logic stays testable without it).
 */
let saved: () => readonly ModelLevel[] | undefined = () => undefined

export const registerLevelsSource = (source: () => readonly ModelLevel[] | undefined): void => {
  saved = source
}

/** Every level now: the three built-in ones (as renamed) and the ones the user made. */
export const currentLevels = (): ModelLevel[] => modelLevels(saved())
