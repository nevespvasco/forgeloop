import type { FactoryTemplate, Project, TemplateCategory } from '@shared/domain'
import { projectTemplatesFirst } from '@shared/project-helpers'
import { filterByWords } from '../../lib/listFilter'
import { CATEGORY_ORDER } from './categories'

export type TemplateTab = 'project' | 'mine' | 'builtin'

export interface TemplateGroups {
  /** Templates the project links to, in the project's own order. Empty without a project. */
  project: FactoryTemplate[]
  /** Templates the user made. */
  mine: FactoryTemplate[]
  /** The shipped ones. A user's edit of a shipped template stands in for it here. */
  builtin: FactoryTemplate[]
}

/**
 * Splits the gallery into the three groups the page shows as tabs. The search runs over all of them, so every tab can show
 * how many matches it holds. A template can be in the project tab and in its own group at once: only one tab shows.
 */
export function groupTemplates(templates: readonly FactoryTemplate[], project: Pick<Project, 'templateIds'> | null | undefined, query: string): TemplateGroups {
  const matching = filterByWords(templates, query, (t) => `${t.name} ${t.description ?? ''}`)
  const ordered = projectTemplatesFirst(matching, project)
  const linked = new Set(project?.templateIds ?? [])
  return {
    project: ordered.filter((t) => linked.has(t.id)),
    mine: matching.filter((t) => t.custom && !t.replaces),
    builtin: matching.filter((t) => !t.custom || t.replaces !== undefined)
  }
}

/** The tab to open on: the project's own templates if it has any, then yours, then the built-in ones. */
export function defaultTab(groups: TemplateGroups, hasProject: boolean): TemplateTab {
  if (hasProject && groups.project.length > 0) return 'project'
  if (groups.mine.length > 0) return 'mine'
  return 'builtin'
}

/** Built-in templates split by category, in display order, skipping empty categories. */
export function byCategory(templates: readonly FactoryTemplate[]): { category: TemplateCategory; items: FactoryTemplate[] }[] {
  return CATEGORY_ORDER.map((category) => ({ category, items: templates.filter((t) => t.category === category) })).filter((g) => g.items.length > 0)
}
