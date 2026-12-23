import { PageHeader } from '@/components/PageHeader'
import { useDocumentTitle } from '@/lib/hooks'
import { WorkList } from './WorkList'
import './work.css'

/** Where work comes from: the issues, pull requests and notes a factory can start on. */
export function WorkPage() {
  useDocumentTitle('Work · Forgeloop')
  return (
    <div className="page page--fill work">
      <PageHeader title="Work" />
      <WorkList />
    </div>
  )
}
