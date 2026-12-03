import { PrRefSchema } from '@shared/ci'
import type { PublishTarget, Run } from '@shared/domain'
import { applyAiSection, parseAiSection } from '@shared/pr-description'
import { AppError } from '../errors'
import type { GithubClient } from './github'

/** GitHub rejects a pull request description longer than this many characters. */
export const PR_BODY_LIMIT = 65_536

export interface DescriptionPreview {
  target: Extract<PublishTarget, { kind: 'github-pr-description' }>
  destination: string
  title: string
  /** The WHOLE description as it will be written: the author's text untouched, plus the marked section. */
  body: string
  truncated: boolean
  /** The commit the AI text describes. Goes into the marker and into the watch, so staleness can be told later. */
  describedAtSha: string
}

/**
 * Builds what `publish` would write, from the stored run and the description as it is on GitHub right now (fetched
 * fresh each time). Because the whole new description is what the digest covers, a person editing the description
 * between preview and confirmation invalidates the preview instead of being overwritten.
 */
export async function buildDescriptionPreview(args: {
  github: Pick<GithubClient, 'getPrBody'>
  run: Run
  output: string
  target: { repo: string; number: number }
}): Promise<DescriptionPreview> {
  const parsed = PrRefSchema.safeParse({ repo: args.target.repo, number: args.target.number })
  if (!parsed.success) throw new AppError('That is not a valid pull request.', 'invalid')
  const ref = parsed.data
  const { run } = args

  const current = await args.github.getPrBody(ref)
  if (current.state !== 'open') throw new AppError('This pull request is closed or merged, so its description is left alone.', 'invalid')

  // The marker records the commit the text was written for. A run started from this pull request knows it; otherwise
  // (a run about something else) the best statement available is the commit that is head now.
  const fromThisPr = run.origin?.ref.source === 'github' && run.origin.ref.repo.toLowerCase() === ref.repo.toLowerCase() && run.origin.ref.number === ref.number
  const describedAtSha = (fromThisPr ? run.origin?.headSha : undefined) ?? current.headSha

  const footer = `\n\n<sub>Written by AI Factory · run ${run.id} · commit ${describedAtSha.slice(0, 7)}</sub>`
  let content = args.output.trim() + footer
  let truncated = false
  const build = (text: string) => {
    try {
      return applyAiSection(current.body, text, describedAtSha)
    } catch (error) {
      throw new AppError(`${error instanceof Error ? error.message : 'The description markers are damaged.'} Fix the description by hand, then try again.`, 'invalid')
    }
  }
  let applied = build(content)
  if (applied.body.length > PR_BODY_LIMIT) {
    const overhead = applied.body.length - content.length
    const room = PR_BODY_LIMIT - overhead - 120
    if (room < 500) throw new AppError('The description is already too close to GitHub\'s length limit to add a section.', 'invalid')
    content = `${args.output.trim().slice(0, room - footer.length)}\n\n… (cut to fit a pull request description)${footer}`
    truncated = true
    applied = build(content)
  }

  const existing = parseAiSection(current.body)
  const behind = describedAtSha !== current.headSha
  return {
    target: { kind: 'github-pr-description', repo: ref.repo, number: ref.number },
    destination: `${ref.repo}#${ref.number} · ${existing.kind === 'ok' ? 'replaces the AI Factory section' : 'adds an AI Factory section'} of the description${
      behind ? ` (written for ${describedAtSha.slice(0, 7)}; the branch is now at ${current.headSha.slice(0, 7)}, so it will be marked out of date)` : ''
    }`,
    title: `${ref.repo}#${ref.number} description`,
    body: applied.body,
    truncated,
    describedAtSha
  }
}
