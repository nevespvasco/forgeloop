import { useState } from 'react'
import { Tabs, TabsContent } from 'aifactory-ui'
import { Page, PageHead, TabBar } from '../components/ui'
import type { Route, SettingsTab } from '../lib/route'
import { GeneralTab } from './settings/GeneralTab'
import { IntegrationsTab } from './settings/IntegrationsTab'
import { ProvidersTab } from './settings/ProvidersTab'

/** What belongs to this installation and not to one project (ADR-0178). */
export function SettingsView({ route, go }: { route: Extract<Route, { view: 'settings' }>; go(route: Route): void }) {
  const [tab, setTab] = useState<SettingsTab>(route.tab ?? 'providers')
  return (
    <Tabs variant="underline" className="ap-tabbed" value={tab} onValueChange={(v) => setTab(v as SettingsTab)}>
      <Page
        head={
          <PageHead title="Settings">
            <TabBar label="Settings" tabs={[{ id: 'providers', label: 'Providers' }, { id: 'integrations', label: 'Integrations' }, { id: 'general', label: 'General' }]} />
          </PageHead>
        }
      >
        <TabsContent value="providers" className="ap-tab ap-form-pane"><ProvidersTab /></TabsContent>
        <TabsContent value="integrations" className="ap-tab ap-form-pane"><IntegrationsTab open={route.integration} /></TabsContent>
        <TabsContent value="general" className="ap-tab ap-form-pane"><GeneralTab go={go} /></TabsContent>
      </Page>
    </Tabs>
  )
}
