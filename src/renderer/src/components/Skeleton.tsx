import type { CSSProperties } from 'react'
import { Skeleton as KitSkeleton } from '@nevespvasco/dark-ui-kit'
import { Card } from '@/components/Card'

/** The kit's placeholder. The `skeleton` class makes it arrive late (feature CSS), so a quick load never flashes one. */
export function Skeleton({ width, height = 14, style }: { width?: number | string; height?: number | string; style?: CSSProperties }) {
  return <KitSkeleton className="skeleton" width={width} height={height} style={style} />
}

/** Placeholder block announced once to assistive tech. */
export function SkeletonBlock({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="skeleton-block" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} width={`${90 - ((i * 17) % 40)}%`} />
      ))}
    </div>
  )
}

export function SkeletonCards({ count = 6, label = 'Loading' }: { count?: number; label?: string }) {
  return (
    <div className="card-grid" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <Card key={i} className="card--skeleton" aria-hidden="true">
          <Skeleton width="55%" height={16} />
          <Skeleton width="90%" />
          <Skeleton width="70%" />
          <Skeleton width="35%" height={20} style={{ marginTop: 8 }} />
        </Card>
      ))}
    </div>
  )
}
