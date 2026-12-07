import { missingStandardExcludes } from '@shared/context-defaults'
import { Button } from '@/components/Button'

interface Props {
  exclude: readonly string[]
  onChange(exclude: string[]): void
}

/** Adds the standard noise files (minified output, source maps, logs, snapshots, licences) to an Exclude list; hidden once they are all there. */
export function StandardExcludes({ exclude, onChange }: Props) {
  const missing = missingStandardExcludes(exclude)
  if (missing.length === 0) return null
  return (
    <div className="row">
      <Button size="sm" icon="plus" onClick={() => onChange([...exclude, ...missing])} title={missing.join(', ')}>
        Add standard files to exclude
      </Button>
    </div>
  )
}
