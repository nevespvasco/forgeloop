import { createContext, useContext } from 'react'

/** Which step the pane beside the list shows. `focusTitle` puts the cursor in its name, for a step that was just made. */
export interface StepSelection {
  selected: string | undefined
  select(id: string | undefined, focusTitle?: boolean): void
}

export const StepSelectionContext = createContext<StepSelection>({ selected: undefined, select: () => undefined })
export const useStepSelection = (): StepSelection => useContext(StepSelectionContext)
