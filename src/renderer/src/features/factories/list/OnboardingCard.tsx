import './list.css'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'

/** First-run banner: nothing can run yet, and the setup checklist says exactly why. */
export function OnboardingCard() {
  return (
    <Callout tone="warning" className="onboarding" icon={<Icon name="key" size={16} />} title="Set up a provider first" aria-label="Finish setting up">
      <p>Factories need an AI service to run. Paste an API key, or use the <code>claude</code> command if it is installed on this computer.</p>
      <div className="row row--wrap">
        <Button size="sm" variant="primary" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Set up a provider</Button>
        <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'general' })}>See what is missing</Button>
      </div>
    </Callout>
  )
}
