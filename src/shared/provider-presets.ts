import type { ProviderConfig } from '@shared/domain'

/**
 * Providers shipped with the app. Users can edit them but not delete them. `added: false` presets are offered in the
 * Add provider menu instead of the list until the user adds them.
 */
export const PRESET_PROVIDERS: ProviderConfig[] = [
  {
    id: 'anthropic',
    added: true,
    name: 'Claude API',
    kind: 'anthropic-api',
    enabled: true,
    description: 'Bring your own Anthropic API key.',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-5-5',
    models: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    requiresKey: true,
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'claude-cli',
    added: true,
    name: 'Claude CLI',
    kind: 'cli',
    enabled: true,
    description: 'Uses the installed `claude` command and your Claude subscription login. Runs inside the project folder and may edit its files.',
    defaultModel: '',
    models: ['sonnet', 'opus', 'haiku'],
    requiresKey: false,
    command: 'claude',
    args: ['-p', '--output-format', 'text'],
    editArgs: ['--permission-mode', 'acceptEdits'],
    modelFlag: '--model',
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'codex-cli',
    added: false,
    name: 'Codex CLI',
    kind: 'cli',
    enabled: false,
    description: 'Uses the installed `codex` command in non-interactive mode. Which models you can use depends on your plan or API project.',
    defaultModel: '',
    // Empty default: the CLI picks its own recommended model. Ids from OpenAI's Codex model list, most capable first.
    models: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
    requiresKey: false,
    command: 'codex',
    args: ['exec', '-'],
    editArgs: ['--sandbox', 'workspace-write'],
    modelFlag: '--model',
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'gemini-cli',
    added: false,
    name: 'Gemini CLI',
    kind: 'cli',
    enabled: false,
    description: 'Uses the installed `gemini` command in non-interactive mode.',
    defaultModel: '',
    // One current id per tier from Google's model list: Pro, Flash and Flash-Lite. Gemini 4 ids are not listed because the CLI says it is not optimized for them.
    models: ['gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    requiresKey: false,
    command: 'gemini',
    args: ['-p'],
    editArgs: ['--approval-mode', 'auto_edit'],
    modelFlag: '--model',
    promptVia: 'arg',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'claude-acp',
    added: false,
    name: 'Claude (ACP)',
    kind: 'acp',
    enabled: false,
    description: 'Runs `claude-agent-acp` over the Agent Client Protocol, using your Claude login. Permissions, costs and edits follow the factory\'s autonomy policy.',
    defaultModel: '',
    models: [],
    requiresKey: false,
    command: 'claude-agent-acp',
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'codex-acp',
    added: false,
    name: 'Codex (ACP)',
    kind: 'acp',
    enabled: false,
    description: 'Runs `codex-acp` over the Agent Client Protocol. Permissions, costs and edits follow the factory\'s autonomy policy.',
    defaultModel: '',
    models: [],
    requiresKey: false,
    command: 'codex-acp',
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'openai',
    added: false,
    name: 'OpenAI API',
    kind: 'openai-compatible',
    enabled: false,
    description: 'Bring your own OpenAI API key.',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
    // The current flagship cards on OpenAI's model page, most capable first. Any other id can be typed in.
    models: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
    requiresKey: true,
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: true
  },
  {
    id: 'ollama',
    added: false,
    name: 'Local model (Ollama)',
    kind: 'openai-compatible',
    enabled: false,
    description: 'A model served locally by Ollama or any OpenAI-compatible local server. No key needed.',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    models: [],
    requiresKey: false,
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    // Local inference costs nothing per token. Hosted prices are deliberately not shipped: they change, and the user enters their own.
    pricing: { '*': { inputPerMTok: 0, outputPerMTok: 0 } },
    builtin: true
  }
]
