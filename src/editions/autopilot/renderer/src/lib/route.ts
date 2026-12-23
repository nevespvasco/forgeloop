/**
 * Where the window can go. One type for the sidebar, the command menu and every button that says "Open …", so a line that names a
 * place can also take the person there. Pure, so it is tested without a DOM.
 */

export type ProjectTab = 'tasks' | 'merge' | 'environment' | 'limits' | 'advanced'
export type SettingsTab = 'providers' | 'integrations' | 'general'
/** An integration whose own dialog opens on arrival. */
export type IntegrationId = 'github' | 'linear' | 'notion' | 'obsidian' | 'typesafe'

export type Route =
  | { view: 'work'; task?: { projectId: string; taskId: string } }
  | { view: 'projects'; projectId?: string; tab?: ProjectTab }
  | { view: 'usage' }
  | { view: 'settings'; tab?: SettingsTab; integration?: IntegrationId }

export type View = Route['view']

/** Going from one tab of a project to another keeps the project's form; anything else leaves it. With no project named, the first one is open. */
export function leavesProject(from: Route, to: Route): boolean {
  return from.view === 'projects' && !(from.projectId !== undefined && to.view === 'projects' && to.projectId === from.projectId)
}

const INTEGRATIONS: readonly IntegrationId[] = ['github', 'linear', 'notion', 'obsidian', 'typesafe']
export const isIntegration = (id: string): id is IntegrationId => (INTEGRATIONS as readonly string[]).includes(id)
