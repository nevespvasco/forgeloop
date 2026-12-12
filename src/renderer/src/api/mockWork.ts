import type { WorkItem, WorkItemDetail, WorkItemRef, WorkOrigin, WorkReason } from '@shared/domain'
import { normalizePageId, workItemKey } from '@shared/work'

/** Seed GitHub / Notion / Linear content for the in-memory mock API. Nothing here ever leaves the browser. */

const MIN = 60_000
const HOUR = 3_600_000

const MOCK_NOTION_DATABASE = 'd1b2c3d4e5f60718293a4b5c6d7e8f90'
export const MOCK_NOTION_DATABASE_ID = MOCK_NOTION_DATABASE
export const MOCK_NOTION_PARENT_ID = '0a1b2c3d4e5f60718293a4b5c6d7e8f9'

const ghRef = (repo: string, number: number, kind: 'issue' | 'pr'): WorkItemRef => ({ source: 'github', repo, number, kind })
const notionRef = (pageId: string): WorkItemRef => ({ source: 'notion', pageId })
const linearRef = (id: string): WorkItemRef => ({ source: 'linear', id })
const ghUrl = (repo: string, number: number, kind: 'issue' | 'pr'): string => `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`

interface SeedItem {
  item: WorkItem
  body: string
  comments?: WorkItemDetail['comments']
  pr?: WorkItemDetail['pr']
}

function gh(
  now: number,
  repo: string,
  number: number,
  kind: 'issue' | 'pr',
  title: string,
  reasons: WorkReason[],
  options: { author: string; labels?: string[]; ageMs: number; draft?: boolean; state?: string }
): WorkItem {
  return {
    ref: ghRef(repo, number, kind),
    title,
    url: ghUrl(repo, number, kind),
    state: options.state ?? 'open',
    reasons,
    labels: options.labels ?? [],
    author: options.author,
    container: repo,
    ...(options.draft ? { draft: true } : {}),
    updatedAt: now - options.ageMs
  }
}

const RATE_LIMIT_DIFF = [
  'diff --git a/src/middleware/rate-limit.ts b/src/middleware/rate-limit.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/middleware/rate-limit.ts',
  '@@ -0,0 +1,24 @@',
  '+export interface Options {',
  '+  limit: number',
  '+  windowMs: number',
  '+}',
  '+',
  '+export function rateLimit(options: Options) {',
  '+  const hits = new Map<string, number[]>()',
  '+  return (req: Request): boolean => {',
  '+    const key = req.headers.get("x-forwarded-for") ?? "anonymous"',
  '+    const now = Date.now()',
  '+    const recent = (hits.get(key) ?? []).filter((t) => now - t < options.windowMs)',
  '+    if (recent.length >= options.limit) return false',
  '+    hits.set(key, [...recent, now])',
  '+    return true',
  '+  }',
  '+}',
  'diff --git a/src/index.ts b/src/index.ts',
  '--- a/src/index.ts',
  '+++ b/src/index.ts',
  '@@ -3,6 +3,8 @@',
  ' import { router } from "./routes"',
  '+import { rateLimit } from "./middleware/rate-limit"',
  ' ',
  '+app.use(rateLimit({ limit: 100, windowMs: 60_000 }))',
  ' app.use(router)',
  ''
].join('\n')

/** A note of the mock vault: the inbox lists the ones whose status is ready. */
function note(now: number, path: string, title: string, ageMs: number, labels: string[] = []): WorkItem {
  return { ref: { source: 'obsidian', vaultId: 'notes', path }, title, url: '', state: 'ready', reasons: ['board'], labels, container: 'Notes', updatedAt: now - ageMs }
}

export function seedWork(now = Date.now()): SeedItem[] {
  return [
    {
      item: note(now, 'Tasks/Write the release notes.md', 'Write the release notes', 90 * MIN, ['docs']),
      body: 'Summarise what changed since 0.16 for the changelog.\n\n- keep it to five bullets\n- link each to its pull request'
    },
    {
      item: note(now, 'Tasks/Tidy the settings page copy.md', 'Tidy the settings page copy', 20 * HOUR),
      body: 'The integrations page has three different words for the same thing. Pick one.'
    },
    {
      item: gh(now, 'acme/api', 412, 'pr', 'Add rate limiting middleware', ['review-requested'], { author: 'priya', labels: ['backend', 'security'], ageMs: 2 * HOUR }),
      body: 'Adds a per-client rate limiter in front of the router.\n\n- 100 requests per minute by default\n- keyed on `x-forwarded-for`\n- returns 429 with a `retry-after` header\n\nCloses #398.',
      comments: [
        { author: 'marco', createdAt: now - 5 * HOUR, body: 'Should the limit be configurable per route? I would rather not hard-code 100.' },
        { author: 'priya', createdAt: now - 4 * HOUR, body: 'Good point, I will add an options object in a follow-up. Keeping this PR small.' }
      ],
      pr: { base: 'main', head: 'priya/rate-limit', changedFiles: 2, additions: 27, deletions: 0, ci: 'success', diff: RATE_LIMIT_DIFF, diffTruncated: false }
    },
    {
      item: gh(now, 'acme/web', 988, 'pr', 'Checkout: handle an empty cart', ['review-requested'], { author: 'jonas', labels: ['frontend'], ageMs: 26 * HOUR, draft: true }),
      body: 'Draft: shows an empty state instead of a blank checkout when the cart has no lines.\n\nStill to do: copy review, analytics event.',
      pr: { base: 'main', head: 'jonas/empty-cart', changedFiles: 3, additions: 64, deletions: 12, ci: 'pending', diff: 'diff --git a/src/Checkout.tsx b/src/Checkout.tsx\n@@ -10,3 +10,9 @@\n+  if (cart.lines.length === 0) return <EmptyCart />\n', diffTruncated: false }
    },
    {
      item: gh(now, 'acme/api', 405, 'issue', 'Orders endpoint returns 500 for an empty cart', ['assigned', 'mentioned'], { author: 'lena', labels: ['bug', 'p1'], ageMs: 3 * HOUR }),
      body: 'POST /orders with `{"lines": []}` returns a 500 instead of a 400.\n\n**Expected:** 400 with `{"error":"cart_empty"}`.\n\nStack trace:\n\n```\nTypeError: Cannot read properties of undefined (reading \'total\')\n    at createOrder (src/routes/orders.ts:41)\n```',
      comments: [{ author: 'lena', createdAt: now - 3 * HOUR, body: 'Seen twice in production this week. Customer impact is low but the alert is noisy.' }]
    },
    {
      item: gh(now, 'acme/api', 398, 'issue', 'Document the webhook retry policy', ['assigned'], { author: 'marco', labels: ['docs'], ageMs: 3 * 24 * HOUR }),
      body: 'Customers keep asking how often we retry failed webhooks. Write it down in `docs/webhooks.md`.'
    },
    {
      item: gh(now, 'acme/api', 417, 'pr', 'Retry failed webhooks with backoff', ['authored'], { author: 'dev-user', labels: ['backend'], ageMs: 40 * MIN }),
      body: 'Retries failed webhook deliveries with exponential backoff (1m, 5m, 30m) and stops after 5 attempts.',
      comments: [{ author: 'priya', createdAt: now - 30 * MIN, body: 'CI is red on the integration suite, looks like the clock is not faked.' }],
      pr: { base: 'main', head: 'dev-user/webhook-backoff', changedFiles: 4, additions: 118, deletions: 9, ci: 'failure', diff: 'diff --git a/src/webhooks/deliver.ts b/src/webhooks/deliver.ts\n@@ -22,7 +22,19 @@\n+const DELAYS = [60_000, 300_000, 1_800_000]\n', diffTruncated: false }
    },
    {
      item: gh(now, 'acme/web', 1002, 'pr', 'Upgrade to React 19', ['authored'], { author: 'dev-user', labels: ['dependencies'], ageMs: 2 * 24 * HOUR }),
      body: 'Bumps React and the testing library. Two components needed `ref` changes.',
      pr: { base: 'main', head: 'dev-user/react-19', changedFiles: 14, additions: 210, deletions: 188, ci: 'pending', diff: 'diff --git a/package.json b/package.json\n@@ -12,3 +12,3 @@\n-    "react": "^18.3.1",\n+    "react": "^19.0.0",\n', diffTruncated: false }
    },
    {
      item: gh(now, 'acme/infra', 77, 'issue', 'Rotate the staging credentials', ['mentioned'], { author: 'sam', labels: ['ops'], ageMs: 6 * HOUR }),
      body: '@dev-user can you confirm which services still read the old staging token before we rotate it on Friday?'
    },
    {
      item: {
        ref: linearRef('ENG-218'),
        title: 'Session tokens expire too early',
        url: 'https://linear.app/acme/issue/ENG-218/session-tokens-expire-too-early',
        state: 'In Progress',
        reasons: ['assigned'],
        labels: ['auth', 'bug'],
        author: 'Sam',
        container: 'Engineering',
        updatedAt: now - 70 * MIN
      },
      body: 'Sessions end after 20 minutes instead of the expected 24 hours.\n\n**Expected:** the session lasts 24 hours unless the user signs out.',
      comments: [{ author: 'Ana', createdAt: now - 2 * HOUR, body: 'Reproduced on staging. The refresh job uses seconds where the token store expects milliseconds.' }]
    },
    {
      item: {
        ref: linearRef('ENG-231'),
        title: 'Export workspace settings to CSV',
        url: 'https://linear.app/acme/issue/ENG-231/export-workspace-settings-to-csv',
        state: 'Todo',
        reasons: ['assigned'],
        labels: ['feature'],
        container: 'Engineering',
        updatedAt: now - 9 * HOUR
      },
      body: 'Admins want to download the workspace settings as a CSV for audits.'
    },
    {
      item: {
        ref: notionRef('1f0e2d3c4b5a69788796a5b4c3d2e1f0'),
        title: 'Q4 launch checklist',
        url: 'https://www.notion.so/Q4-launch-checklist-1f0e2d3c4b5a69788796a5b4c3d2e1f0',
        state: 'In progress',
        reasons: ['board'],
        labels: ['launch'],
        author: 'Amara',
        container: 'Product roadmap',
        updatedAt: now - 90 * MIN
      },
      body: '## Scope\n\n- Public API v2 with rate limits\n- Updated pricing page\n- Migration guide for existing customers\n\n## Open questions\n\n- Do we announce the limits before or after the release?'
    },
    {
      item: {
        ref: notionRef('2a1b3c4d5e6f70818293a4b5c6d7e8f9'),
        title: 'Write the migration guide',
        url: 'https://www.notion.so/Write-the-migration-guide-2a1b3c4d5e6f70818293a4b5c6d7e8f9',
        state: 'Not started',
        reasons: ['board'],
        labels: ['docs'],
        container: 'Product roadmap',
        updatedAt: now - 20 * HOUR
      },
      body: 'Explain how customers move from API v1 to v2: renamed fields, the new 429 behaviour, and the deprecation date.'
    },
    {
      item: {
        ref: notionRef('3b2c4d5e6f7081928394a5b6c7d8e9f0'),
        title: 'Customer interview notes: onboarding',
        url: 'https://www.notion.so/Customer-interview-notes-3b2c4d5e6f7081928394a5b6c7d8e9f0',
        state: 'Done',
        reasons: ['board'],
        labels: ['research'],
        container: 'Product roadmap',
        updatedAt: now - 5 * 24 * HOUR
      },
      body: 'Five interviews. Common theme: people do not know where to find their API key after signing up.'
    }
  ]
}

/** What `{{item}}` expands to: the same shape core produces (title, link, metadata, body, comments, pull request). */
export function itemText(detail: Omit<WorkItemDetail, 'text' | 'truncated'>): string {
  const { item, body, comments, pr } = detail
  const lines = [`# ${item.title}`, item.url, `State: ${item.state}${item.draft ? ' (draft)' : ''}${item.author ? ` · Author: ${item.author}` : ''}${item.labels.length ? ` · Labels: ${item.labels.join(', ')}` : ''}`, '', '## Description', body.trim() || '(no description)']
  if (comments.length > 0) {
    lines.push('', '## Comments')
    for (const c of comments) lines.push(`**${c.author}:** ${c.body}`)
  }
  if (pr) {
    lines.push('', '## Pull request', `${pr.base} ← ${pr.head} · ${pr.changedFiles} files · +${pr.additions} −${pr.deletions} · CI: ${pr.ci}`, '', '```diff', pr.diff.trimEnd(), '```')
  }
  return lines.join('\n')
}

export function detailFrom(seed: SeedItem): WorkItemDetail {
  const base = { item: seed.item, body: seed.body, comments: seed.comments ?? [], ...(seed.pr ? { pr: seed.pr } : {}) }
  return { ...base, text: itemText(base), truncated: false }
}

/** A plausible item for a link that is not in the seed, so "paste a link" works with any address. */
export function syntheticSeed(ref: WorkItemRef, now = Date.now()): SeedItem {
  if (ref.source === 'github') {
    const title = ref.kind === 'pr' ? `Pull request #${ref.number}` : `Issue #${ref.number}`
    const item = gh(now, ref.repo, ref.number, ref.kind, title, [], { author: 'octo-user', ageMs: 8 * HOUR })
    return {
      item,
      body: 'This item was opened from a pasted link, so the mock has no real description for it.',
      ...(ref.kind === 'pr'
        ? { pr: { base: 'main', head: 'feature/example', changedFiles: 1, additions: 3, deletions: 1, ci: 'none' as const, diff: 'diff --git a/README.md b/README.md\n@@ -1 +1,3 @@\n-Old\n+New\n+Lines\n', diffTruncated: false } }
        : {})
    }
  }
  if (ref.source === 'linear') {
    const item: WorkItem = {
      ref,
      title: `Linear issue ${ref.id}`,
      url: `https://linear.app/acme/issue/${ref.id}`,
      state: 'Todo',
      reasons: [],
      labels: [],
      container: 'Linear',
      updatedAt: now - 2 * HOUR
    }
    return { item, body: 'This issue was opened from a pasted link, so the mock has no real description for it.' }
  }
  if (ref.source === 'obsidian') {
    const name = ref.path.replace(/\.md$/i, '').split('/').pop() ?? ref.path
    return { item: note(now, ref.path, name, 2 * HOUR), body: 'This note is not in the mock vault, so the mock has no real text for it.' }
  }
  const item: WorkItem = {
    ref,
    title: 'Pasted Notion page',
    url: `https://www.notion.so/${normalizePageId(ref.pageId)}`,
    state: 'Page',
    reasons: [],
    labels: [],
    container: 'Notion',
    updatedAt: now - 2 * HOUR
  }
  return { item, body: 'This page was opened from a pasted link, so the mock has no real content for it.' }
}

export function toOrigin(detail: WorkItemDetail): WorkOrigin {
  return { ref: detail.item.ref, title: detail.item.title, url: detail.item.url }
}

export { workItemKey }
