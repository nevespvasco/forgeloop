import { Segmented } from '@/components/Fields'
import { navigate } from '@/lib/router'

/** History as a list or as a board, at the same place in both headers. */
export function ViewSwitch({ board }: { board: boolean }) {
  return (
    <Segmented
      size="sm"
      label="Show runs as"
      value={board ? 'board' : 'list'}
      options={[{ value: 'list', label: 'List' }, { value: 'board', label: 'Board' }]}
      onChange={(next) => navigate(next === 'board' ? { page: 'history', board: true } : { page: 'history' })}
    />
  )
}
