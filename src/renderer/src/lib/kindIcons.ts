import type { StepKind } from '@shared/domain'
import type { IconName } from '@/components/Icon'

/** The icon of each kind of step, in the editor and in a run. */
export const KIND_ICON: Record<StepKind, IconName> = {
  plan: 'list',
  generate: 'sparkles',
  review: 'eye',
  refine: 'refresh',
  test: 'checkCircle',
  document: 'clipboard',
  custom: 'braces',
  loop: 'loop',
  command: 'terminal',
  parallel: 'fork',
  'pull-request': 'branch',
  device: 'phone',
  quality: 'shield',
  'for-each': 'layers',
  route: 'fork'
}
