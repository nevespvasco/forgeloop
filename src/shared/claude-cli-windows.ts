/**
 * How much context the Claude CLI lets a conversation fill before it compacts it (ADR-0133). Zod-free and pure.
 *
 * Forgeloop does not choose this: the CLI's own setting applies, as in the person's Claude Code. By default that is `auto`, and the
 * app works out the same window from the same rules, so that it hands a conversation to a fresh one well before the CLI would
 * compact it. The rules are Claude Code's documented defaults ("Default auto-compact thresholds",
 * https://code.claude.com/docs/en/model-config.md, checked 2026-12-15 against CLI 2.1.347):
 *
 * * models with a native 1M-token window (Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5 and later, Fable): a 400k window, compacted
 *   at about 367k;
 * * Sonnet 4.6 and Opus 4.6 without `[1m]`: their 200k window;
 * * any other model: its whole window.
 *
 * A person who wants another window for the app puts `--autocompact <n>` in the Claude CLI provider's arguments; the CLI then uses it,
 * and so does this function. Their own `/autocompact` setting or `CLAUDE_CODE_AUTO_COMPACT_WINDOW` also reach the CLI, which the app
 * cannot see in advance: when the CLI compacts, the step says so (`compact_boundary`).
 *
 * The model name comes from the CLI's output: hostile text. It is only matched against the patterns below, never used elsewhere.
 */

/** The window `auto` gives a model with a native 1M-token window. */
export const AUTO_WINDOW_1M = 400_000
/** The smallest window `--autocompact` accepts. */
export const MIN_COMPACT_WINDOW = 100_000

const MODEL = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:[-.](\d{1,2}))?/

/** Whether a model has a native 1M-token window, by family and version. */
function native1M(family: string, major: number, minor: number): boolean {
  if (family === 'fable') return true
  if (family === 'sonnet') return major >= 5
  if (family === 'haiku') return major > 5 || (major === 5 && minor >= 5)
  if (family === 'opus') return major > 4 || (major === 4 && minor >= 7)
  return false
}

/** The window a `--autocompact` value names (`200000`, `200k`, `1M`, or a bare `200` for 200,000), or undefined for `auto` or nonsense. */
export function parseCompactWindow(value: string): number | undefined {
  const m = /^(\d{1,7})(k|m)?$/i.exec(value.trim())
  if (!m) return undefined
  const n = Number(m[1])
  const unit = m[2]?.toLowerCase()
  const tokens = unit === 'm' ? n * 1_000_000 : unit === 'k' || n < 1000 ? n * 1000 : n
  return tokens >= MIN_COMPACT_WINDOW ? tokens : undefined
}

/** The window the person set in the provider's arguments (`--autocompact 200k` or `--autocompact=200k`), if any. */
export function windowFromArgs(args: readonly string[]): number | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--autocompact') return parseCompactWindow(args[i + 1] ?? '')
    if (arg.startsWith('--autocompact=')) return parseCompactWindow(arg.slice('--autocompact='.length))
  }
  return undefined
}

/**
 * The context a conversation with this model may fill before the Claude CLI compacts it. `contextWindow` is the window the CLI
 * reported for the model (0 when unknown). Never more than that window.
 */
export function autoCompactWindow(model: string | undefined, contextWindow: number, providerArgs: readonly string[] = []): number {
  const cap = (n: number): number => (contextWindow > 0 ? Math.min(n, contextWindow) : n)
  const set = windowFromArgs(providerArgs)
  if (set !== undefined) return cap(set)
  const m = MODEL.exec((model ?? '').slice(0, 200).toLowerCase())
  if (!m) return cap(AUTO_WINDOW_1M)
  const family = m[1] as string
  const major = Number(m[2])
  const minor = Number(m[3] ?? 0)
  // The `[1m]` alias never reaches the stream: the CLI reports the bare id, and the 1M window as the context it names.
  const oneM = (model ?? '').toLowerCase().includes('[1m]') || contextWindow >= 1_000_000
  if (native1M(family, major, minor) || oneM) return cap(AUTO_WINDOW_1M)
  if ((family === 'sonnet' || family === 'opus') && major === 4 && minor === 6) return cap(200_000)
  return contextWindow > 0 ? contextWindow : AUTO_WINDOW_1M
}
