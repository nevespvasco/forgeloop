import { ContextSection } from './ContextSection'
import { NewFactoriesSection } from './NewFactoriesSection'

/** What runs may do and what they start from: autonomy, schedules, new-factory defaults, ignored files, memory (ADR-0177). */
export function RunsSection() {
  return (
    <div className="stack">
      <NewFactoriesSection />
      <ContextSection />
    </div>
  )
}
