import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'

/** First-run banner: nothing can run yet, and the setup checklist says exactly why. */
export function OnboardingCard() {
  return (
    <Card as="section" className="onboarding" aria-label="Finish setting up">
      <CardHeader icon={<Icon name="key" size={18} />} title="Finish setting up" />
      <p className="onboarding__text">
        Factories need an AI service to run, and none is ready yet. Paste an API key for Claude, or use the <code>claude</code> command
        if it is installed on this computer. The setup checklist shows what is missing and how to fix it.
      </p>
      <div className="onboarding__actions">
        <Button variant="primary" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Add an API key</Button>
        <Button onClick={() => navigate({ page: 'settings', section: 'setup' })}>Setup checklist</Button>
      </div>
    </Card>
  )
}
