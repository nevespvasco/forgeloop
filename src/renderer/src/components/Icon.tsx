import type { SVGProps } from 'react'
import { ICONS, type IconName } from '../lib/iconMap'

export type { IconName }

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  size?: number
}

/** Decorative by default; pass `aria-label` (and `role="img"`) when the icon is the only content. */
export function Icon({ name, size = 16, ...rest }: IconProps) {
  const Glyph = ICONS[name]
  const labelled = rest['aria-label'] !== undefined
  return <Glyph size={size} strokeWidth={1.75} aria-hidden={labelled ? undefined : true} role={labelled ? 'img' : undefined} focusable="false" {...rest} />
}
