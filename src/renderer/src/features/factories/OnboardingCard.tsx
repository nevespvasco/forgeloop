import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'

/** First-run banner: nothing can run yet, and the setup checklist says exactly why. */
export function OnboardingCard() {
  return (
    <section className="onboarding" aria-labelledby="onboarding-title">
      <span className="onboarding__icon"><Icon name="key" size={18} /></span>
      <div className="onboarding__text">
        <h2 id="onboarding-title">Finish setting up</h2>
        <p>
          Factories need an AI service to run, and none is ready yet. Paste an API key for Claude, or use the <code>claude</code> command
          if it is installed on this computer. The setup checklist shows what is missing and how to fix it.
        </p>
      </div>
      <div className="onboarding__actions">
        <Button variant="primary" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Add an API key</Button>
        <Button onClick={() => navigate({ page: 'settings', section: 'setup' })}>Setup checklist</Button>
      </div>
    </section>
  )
}
