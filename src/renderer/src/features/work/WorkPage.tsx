import { PageHeader } from '@/components/PageHeader'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, type WorkTab } from '@/lib/router'
import { useAwaitingCount } from '@/state/runs'
import { BoardTab } from './board/BoardTab'
import { DecisionsTab } from './decisions/DecisionsTab'
import { FollowUpsTab } from './FollowUpsTab'
import { InboxTab } from './InboxTab'
import './work.css'

/** Where work comes from (GitHub, Notion) and where it stands (the runs board). */
export function WorkPage({ tab = 'inbox' }: { tab?: WorkTab }) {
  useDocumentTitle('Work · Forgeloop')
  const awaiting = useAwaitingCount()
  const tabs: readonly TabItem<WorkTab>[] = [
    { id: 'decisions', label: 'Needs you', badge: awaiting || undefined },
    { id: 'followups', label: 'Follow-ups' },
    { id: 'inbox', label: 'Inbox' },
    { id: 'board', label: 'Board' }
  ]
  return (
    <div className="page page--fill work">
      <PageHeader title="Work" subtitle="Start a factory from an issue, a pull request or a Notion page, and keep an eye on what is running.">
        <div className="work__tabs">
          <Tabs<WorkTab> label="Work sections" idPrefix="work" tabs={tabs} value={tab} onChange={(next) => navigate({ page: 'work', tab: next }, { replace: true })} />
        </div>
      </PageHeader>
      <div className="work__panel" {...tabPanelProps('work', tab)}>
        {tab === 'decisions' ? <DecisionsTab /> : tab === 'followups' ? <FollowUpsTab /> : tab === 'inbox' ? <InboxTab /> : <BoardTab />}
      </div>
    </div>
  )
}
