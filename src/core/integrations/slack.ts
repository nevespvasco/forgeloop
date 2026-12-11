import { AppError } from '../errors'
import { ApiHttp } from './net'

/**
 * Slack as a place to post a run's result, through one incoming webhook (ADR-0083). The webhook URL is the secret: it
 * lives in the secret store, is checked against the one shape Slack issues on every call, and is scrubbed from errors.
 * Nothing is ever read from Slack.
 */

const WEBHOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]{6,}\/[A-Za-z0-9]{6,}\/[A-Za-z0-9]{12,}$/
export const SLACK_TEXT_LIMIT = 3_500

/** Is this the shape of an incoming-webhook URL? Pure: used when the value is saved and again before every post. */
export function isSlackWebhookUrl(value: string): boolean {
  return WEBHOOK.test(value.trim())
}

/**
 * Markdown to Slack's own markup. `&`, `<` and `>` are escaped first, so model output can never form a link, a channel
 * mention (`<!channel>`) or a user mention that notifies people.
 */
export function markdownToMrkdwn(markdown: string): string {
  const escaped = markdown.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return escaped
    .split('\n')
    .map((line) => {
      const heading = /^#{1,6}\s/.exec(line)
      const text = heading ? `*${line.slice(heading[0].length).trimStart()}*` : line
      return text
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/\[([^\]]{1,300})\]\((https?:\/\/[^\s)]{1,2000})\)/g, '<$2|$1>')
        .replace(/^(\s*)[-*]\s+/, '$1• ')
    })
    .join('\n')
}

export interface SlackDeps {
  webhook(): Promise<string | undefined>
  fetch?: typeof fetch
}

export class SlackClient {
  constructor(private readonly deps: SlackDeps) {}

  private async webhook(): Promise<string> {
    const url = (await this.deps.webhook())?.trim()
    if (!url) throw new AppError('No Slack webhook is saved. Add one in Settings → Integrations.', 'config')
    if (!isSlackWebhookUrl(url)) throw new AppError('The saved Slack webhook is not an incoming-webhook URL (https://hooks.slack.com/services/…). Save it again.', 'config')
    return url
  }

  /** A format check only: Slack has no call that proves a webhook without posting to it. */
  async whoami(): Promise<{ account: string; warnings: string[] }> {
    await this.webhook()
    return { account: 'Incoming webhook', warnings: ['Slack cannot confirm a webhook without posting; the first message will show whether it works.'] }
  }

  /** Posts `markdown`, already capped by the caller. Slack answers `ok` in plain text. */
  async post(markdown: string): Promise<void> {
    const url = new URL(await this.webhook())
    const http = new ApiHttp({
      base: url.origin,
      service: 'Slack',
      fetch: this.deps.fetch,
      headers: async () => ({}),
      secrets: () => [url.toString(), url.pathname]
    })
    await http.ok({ method: 'POST', path: url.pathname, json: { text: markdownToMrkdwn(markdown), unfurl_links: false, unfurl_media: false } })
  }
}
