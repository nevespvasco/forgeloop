import type { IntegrationsSettings, PublishRequest, PublishTarget, WorkOrigin } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import type { IconName } from '@/components/Icon'

export interface PublishChoice {
  id: string
  label: string
  icon: IconName
  target: PublishTarget
  /** Why the choice cannot be used yet; the menu shows it greyed out instead of hiding it. */
  disabledReason?: string
}

/**
 * Where a run's output can be sent. GitHub and Linear comments, the AI section of a pull request description and Notion
 * appends go back to the item the run started from; Slack posts to the channel of the saved webhook; "new Notion page" works for any run once a parent page is chosen in Settings.
 */
export function publishChoices(origin: WorkOrigin | undefined, integrations: IntegrationsSettings | undefined): PublishChoice[] {
  const github = integrations?.github
  const notion = integrations?.notion
  const linear = integrations?.linear
  const slack = integrations?.slack
  const obsidian = integrations?.obsidian
  const choices: PublishChoice[] = []

  if (origin?.ref.source === 'github') {
    const { repo, number } = origin.ref
    choices.push({
      id: 'github-comment',
      label: `Comment on ${workItemLabel(origin.ref)}`,
      icon: 'send',
      target: { kind: 'github-comment', repo, number },
      ...(github?.enabled ? {} : { disabledReason: 'Turn on GitHub in Settings → Integrations first.' })
    })
    if (origin.ref.kind === 'pr') {
      choices.push({
        id: 'github-pr-description',
        label: `Update the AI section of ${workItemLabel(origin.ref)}'s description`,
        icon: 'edit',
        target: { kind: 'github-pr-description', repo, number },
        ...(github?.enabled ? {} : { disabledReason: 'Turn on GitHub in Settings → Integrations first.' })
      })
    }
  }
  if (origin?.ref.source === 'notion') {
    choices.push({
      id: 'notion-append',
      label: 'Append to the Notion page',
      icon: 'send',
      target: { kind: 'notion-append', pageId: origin.ref.pageId },
      ...(notion?.enabled ? {} : { disabledReason: 'Turn on Notion in Settings → Integrations first.' })
    })
  }
  if (origin?.ref.source === 'obsidian') {
    choices.push({
      id: 'obsidian-append',
      label: 'Add to the end of the note',
      icon: 'send',
      target: { kind: 'obsidian-append' },
      ...(obsidian?.enabled ? {} : { disabledReason: 'Turn on Obsidian in Settings → Integrations first.' })
    })
  }
  if (origin?.ref.source === 'linear') {
    choices.push({
      id: 'linear-comment',
      label: `Comment on ${workItemLabel(origin.ref)}`,
      icon: 'send',
      target: { kind: 'linear-comment', issue: origin.ref.id },
      ...(linear?.enabled ? {} : { disabledReason: 'Turn on Linear in Settings → Integrations first.' })
    })
  }
  choices.push({
    id: 'notion-page',
    label: 'Save as a new Notion page',
    icon: 'file',
    target: { kind: 'notion-page' },
    ...(!notion?.enabled
      ? { disabledReason: 'Turn on Notion in Settings → Integrations first.' }
      : !notion.parentPageId
        ? { disabledReason: 'Choose a parent page in Settings → Integrations first.' }
        : {})
  })
  choices.push({
    id: 'slack-message',
    label: 'Post to Slack',
    icon: 'send',
    target: { kind: 'slack-message' },
    ...(slack?.enabled ? {} : { disabledReason: 'Turn on Slack and add a webhook in Settings → Integrations first.' })
  })
  // One entry per vault: the note is new, in that vault's folder for new notes. Core checks the vault again.
  const vaults = obsidian?.vaults ?? []
  if (vaults.length === 0 || !obsidian?.enabled) {
    choices.push({
      id: 'obsidian-note',
      label: 'Save as a new Obsidian note',
      icon: 'file',
      target: { kind: 'obsidian-note' },
      disabledReason: obsidian?.enabled ? 'Add a vault in Settings → Integrations first.' : 'Turn on Obsidian and add a vault in Settings → Integrations first.'
    })
  } else {
    for (const vault of vaults)
      choices.push({
        id: `obsidian-note:${vault.id}`,
        label: vaults.length === 1 ? 'Save as a new Obsidian note' : `Save as a new note in ${vault.name}`,
        icon: 'file',
        target: { kind: 'obsidian-note', vaultId: vault.id }
      })
  }
  return choices
}

export function publishRequest(runId: string, target: PublishTarget, path?: string): PublishRequest {
  return { runId, target, ...(path ? { path } : {}) }
}
