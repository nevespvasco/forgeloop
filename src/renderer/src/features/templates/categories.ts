import type { TemplateCategory } from '@shared/domain'

export const CATEGORY_LABEL: Record<TemplateCategory, string> = {
  build: 'Build',
  fix: 'Fix',
  quality: 'Quality',
  docs: 'Docs'
}
export const CATEGORY_ORDER: TemplateCategory[] = ['build', 'fix', 'quality', 'docs']
