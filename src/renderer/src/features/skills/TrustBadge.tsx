import { Badge } from '@/components/Badge'

/** Whether a skill's current content has been reviewed: the one wording and look for every skill list and review. */
export function TrustBadge({ trusted }: { trusted: boolean }) {
  return (
    <Badge tone={trusted ? 'success' : 'warning'} icon={trusted ? 'checkCircle' : 'alert'}>
      {trusted ? 'Trusted' : 'Needs review'}
    </Badge>
  )
}
