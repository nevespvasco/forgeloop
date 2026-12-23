import { Button } from '@/components/Button'
import { archivedCount } from '@/lib/projectTree'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'

/** The way back for what was archived. Only there when something is (ADR-0044). */
export function ArchivedButton() {
  const count = useCatalog((s) => archivedCount(s.projects.data, s.factories.data))
  const open = useTree((s) => s.setArchivedOpen)
  return count > 0 ? <Button variant="ghost" icon="archive" onClick={() => open(true)}>Archived ({count})</Button> : null
}
