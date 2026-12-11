import { Button } from '@/components/Button'
import { Banner } from '@/components/Bits'
import { navigate } from '@/lib/router'

/** First-run banner: nothing can run yet, and the setup checklist says exactly why. */
export function OnboardingCard() {
  return (
    <Banner
      icon="key"
      tone="accent"
      title="Finish setting up"
      actions={
        <>
          <Button variant="primary" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Add an API key</Button>
          <Button onClick={() => navigate({ page: 'settings', section: 'setup' })}>Setup checklist</Button>
        </>
      }
    >
      Factories need an AI service to run, and none is ready yet. Paste an API key for Claude, or use the <code>claude</code> command
      if it is installed on this computer. The setup checklist shows what is missing and how to fix it.
    </Banner>
  )
}
