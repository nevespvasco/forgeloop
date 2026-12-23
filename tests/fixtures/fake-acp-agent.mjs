// A deterministic ACP agent for tests: speaks JSON-RPC over stdio by hand (no SDK), so it checks the client independently.
// Usage: node fake-acp-agent.mjs <scenario> [logFile]. The optional third argument is a file that receives one line per interesting thing that happened.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const scenario = process.argv[2] ?? 'simple'
const log = (line) => {
  if (process.argv[3]) appendFileSync(process.argv[3], `${line}\n`) // NOSONAR: a test fixture; the tests pass a file in their own temp folder
}
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OPTIONS = [
  { optionId: 'ao', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'aa', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'ro', name: 'Reject', kind: 'reject_once' }
]

let nextId = 100
const waiting = new Map()
const ask = (toolCall) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall, options: OPTIONS } })
  })

const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method, params: { sessionId: 's1', ...params } })
  })
let cwd = ''
let mcpServers = []
let imageBlocks = 0
let turns = 0
const sess = scenario.startsWith('sess')
const nocontinue = scenario === 'sess-nocontinue'
const CONFIG_OPTIONS = [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'Fast model' }, { value: 'm2', name: 'Big model' }] },
  { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'code', options: [{ value: 'code', name: 'Code' }, { value: 'plan', name: 'Plan' }] }
]
let cancelled = false
let sessionCost = 0
let promptId
const finish = (stopReason, usage) =>
  send({ id: promptId, result: { stopReason, ...(usage ? { usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens } } : {}) } })

async function prompt() {
  switch (scenario) {
    case 'simple':
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking…' } })
      say('Hello ')
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read README.md', kind: 'read', status: 'in_progress', locations: [{ path: 'README.md' }] })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
      say('world')
      return finish('end_turn', { inputTokens: 12, outputTokens: 3 })
    case 'nousage':
      say('a'.repeat(40))
      return finish('end_turn')
    case 'cancel':
    case 'hang':
      say('started ')
      await sleep(60_000)
      return finish('end_turn')
    case 'permission': {
      const answer = await ask({ toolCallId: 't2', title: 'Run npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } })
      log(`answer:${answer.outcome?.outcome}:${answer.outcome?.optionId ?? ''}`)
      say(`answer:${answer.outcome?.optionId ?? answer.outcome?.outcome}`)
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'long': {
      // Two commands that push at their very end: one as long as the app shows (20,000 characters), one a character over (ADR-0034).
      for (const size of [20_000, 20_001]) {
        const end = '\ngit push origin main'
        const answer = await ask({ toolCallId: `l${size}`, title: 'Run a long command', kind: 'execute', status: 'pending', rawInput: { command: 'echo '.padEnd(size - end.length, 'x') + end } })
        say(`[${size}:${answer.outcome?.optionId ?? answer.outcome?.outcome}]`)
      }
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'always': {
      for (const n of [1, 2]) {
        const answer = await ask({ toolCallId: `t${n}`, title: 'Run npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } })
        log(`answer${n}:${answer.outcome?.optionId ?? answer.outcome?.outcome}`)
        say(`[${n}:${answer.outcome?.optionId ?? answer.outcome?.outcome}]`)
      }
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'ctx':
    case 'ctx-full': {
      update({ sessionUpdate: 'usage_update', used: scenario === 'ctx-full' ? 900 : 100, size: 1000 })
      say('.')
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'cumulative': {
      // A real agent reports what the whole session has cost so far, and that total keeps growing across prompts.
      sessionCost += 1
      update({ sessionUpdate: 'usage_update', used: 1, size: 1000, cost: { amount: sessionCost, currency: 'USD' } })
      say('.')
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'budget': {
      let spent = 0
      for (let i = 0; i < 40 && !cancelled; i++) {
        spent += 0.5
        update({ sessionUpdate: 'usage_update', used: i, size: 1000, cost: { amount: spent, currency: 'USD' } })
        say(`.`)
        await sleep(25)
      }
      return finish(cancelled ? 'cancelled' : 'end_turn', { inputTokens: 5, outputTokens: 5 })
    }
    case 'hostile': {
      update({ sessionUpdate: 'made_up_update', anything: true })
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } })
      update({ sessionUpdate: 'tool_call', toolCallId: 'x'.repeat(5000), title: 'nope' })
      update({ sessionUpdate: 'tool_call', toolCallId: 'h1', title: `bad\u0007\ntitle ${'T'.repeat(2000)}`, kind: 'rm -rf', status: 'weird', rawInput: { command: 'C'.repeat(10_000) } })
      update({ sessionUpdate: 'usage_update', cost: { amount: -5, currency: 'USD' } })
      update({ sessionUpdate: 'usage_update', cost: { amount: 'lots', currency: 'USD' } })
      say('ok'.padEnd(300 * 1024, 'k'))
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'workspace': {
      const note = await rpc('fs/read_text_file', { path: `${cwd}/note.txt` })
      say(`[read:${note.content ?? note.__error}]`)
      const secret = await rpc('fs/read_text_file', { path: `${cwd}/.env` })
      say(`[env:${secret.__error ? 'refused' : 'LEAKED'}]`)
      const outside = await rpc('fs/write_text_file', { path: '/etc/forgeloop-test', content: 'x' })
      say(`[outside:${outside.__error ? 'refused' : 'WROTE'}]`)
      const wrote = await rpc('fs/write_text_file', { path: `${cwd}/out/new.txt`, content: 'staged text' })
      say(`[write:${wrote.__error ? 'refused' : 'ok'}]`)
      const back = await rpc('fs/read_text_file', { path: `${cwd}/out/new.txt` })
      say(`[back:${back.content ?? back.__error}]`)
      update({ sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit out/new.txt', kind: 'edit', status: 'in_progress' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed', content: [{ type: 'diff', path: `${cwd}/out/new.txt`, newText: 'staged text' }] })
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'terminal': {
      const made = await rpc('terminal/create', { command: 'node', args: ['-e', 'console.log("from-terminal")'] })
      if (made.__error) {
        say(`[create:${made.__error}]`)
        return finish('end_turn')
      }
      update({ sessionUpdate: 'tool_call', toolCallId: 'x1', title: 'node -e', kind: 'execute', status: 'in_progress', content: [{ type: 'terminal', terminalId: made.terminalId }] })
      await rpc('terminal/wait_for_exit', { terminalId: made.terminalId })
      const out = await rpc('terminal/output', { terminalId: made.terminalId })
      say(`[out:${String(out.output).trim()}]`)
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'x1', status: 'completed' })
      await rpc('terminal/release', { terminalId: made.terminalId })
      const shell = await rpc('terminal/create', { command: 'echo hi; echo there' })
      const so = shell.__error ? `[shell:${shell.__error}]` : (await rpc('terminal/wait_for_exit', { terminalId: shell.terminalId }), `[shell:${String((await rpc('terminal/output', { terminalId: shell.terminalId })).output).trim()}]`)
      say(so)
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'sess':
    case 'sess-resume':
    case 'sess-nocontinue': {
      turns++
      update({ sessionUpdate: 'usage_update', used: turns * 400, size: 1000 })
      say(`[turn ${turns}]`)
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'plan': {
      update({ sessionUpdate: 'plan', entries: [{ content: 'Read the code', priority: 'high', status: 'completed' }, { content: 'Write the fix', priority: 'high', status: 'in_progress' }, { content: 'x'.repeat(1000), priority: 'low', status: 'pending' }] })
      say('planned')
      return finish('end_turn', { inputTokens: 1, outputTokens: 1 })
    }
    case 'images':
      say(`[images:${imageBlocks}]`)
      return finish('end_turn')
    case 'elicit': {
      const bad = await rpc('elicitation/create', { mode: 'form', message: 'Two fields', requestedSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } } })
      say(`[two:${bad.action}]`)
      const good = await rpc('elicitation/create', { mode: 'form', message: 'Which database?', requestedSchema: { type: 'object', properties: { db: { type: 'string' } } } })
      say(`[one:${good.action}:${good.content?.db ?? ''}]`)
      return finish('end_turn')
    }
    case 'mcp': {
      const server = mcpServers[0]
      log(`mcp:${mcpServers.map((s) => s.name).join(',')}`)
      if (!server) return finish('end_turn')
      const child = spawn(server.command, server.args, { env: { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] })
      const pending = new Map()
      let buf = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d) => {
        buf += d
        let i
        while ((i = buf.indexOf('\n')) !== -1) {
          const msg = JSON.parse(buf.slice(0, i))
          buf = buf.slice(i + 1)
          pending.get(msg.id)?.(msg)
        }
      })
      let id = 0
      const call = (method, params) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`) })
      const tool = async (name, args) => {
        const r = await call('tools/call', { name, arguments: args })
        return `${r.result?.isError ? 'ERR:' : ''}${r.result?.content?.[0]?.text ?? r.error?.message}`
      }
      await call('initialize', { protocolVersion: '2024-11-05' })
      const listed = await call('tools/list', {})
      say(`[tools:${listed.result.tools.length}]`)
      say(`[ctx:${(await tool('run_context', {})).split('\n')[0]}]`)
      say(`[save:${await tool('memory_save', { text: 'remember this' })}]`)
      say(`[skill:${await tool('skills_get', { name: 'nope' })}]`)
      say(`[ask:${await tool('human_ask', { question: 'Which db?' })}]`)
      say(`[bad:${await tool('rm_rf', {})}]`)
      child.stdin.end()
      return finish('end_turn')
    }
    case 'refusal':
      return finish('refusal')
    case 'crash':
      process.stderr.write('boom: the agent fell over\n')
      process.exit(3)
      break
    case 'oversize':
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(5 * 1024 * 1024) } } } })}\n`)
      await sleep(60_000)
      break
    default:
      throw new Error(`unknown scenario ${scenario}`)
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.method === 'initialize') {
    log(`initialize:${JSON.stringify(m.params.clientCapabilities ?? {})}`)
    return send({ id: m.id, result: { protocolVersion: scenario === 'v2' ? 2 : 1, agentCapabilities: scenario === 'images' ? { promptCapabilities: { image: true } } : sess ? { loadSession: scenario === 'sess', sessionCapabilities: { ...(scenario === 'sess-resume' ? { resume: {} } : {}), close: {} } } : {}, authMethods: [] } })
  }
  if (m.method === 'session/new') {
    cwd = m.params.cwd
    mcpServers = m.params.mcpServers ?? []
    log(`new:${m.params.cwd ? 'cwd' : 'nocwd'}`)
    return send({ id: m.id, result: { sessionId: 's1', ...(sess ? { configOptions: CONFIG_OPTIONS } : {}) } })
  }
  if (m.method === 'session/prompt') {
    promptId = m.id
    const text = (m.params.prompt ?? []).map((b) => b.text ?? '').join('')
    imageBlocks = (m.params.prompt ?? []).filter((b) => b.type === 'image').length
    log(`prompt:${text.length}`)
    if (scenario.startsWith('ctx')) log(`text:${JSON.stringify(text)}`)
    void prompt()
    return
  }
  if (m.method === 'session/resume' || m.method === 'session/load') {
    log(`${m.method.split('/')[1]}:${m.params.sessionId}`)
    if (m.method === 'session/load') say('[replayed history]')
    return send({ id: m.id, result: { configOptions: CONFIG_OPTIONS } })
  }
  if (m.method === 'session/set_config_option') {
    log(`config:${m.params.configId}=${m.params.value}`)
    return send({ id: m.id, result: { configOptions: CONFIG_OPTIONS } })
  }
  if (m.method === 'session/close') {
    log('close')
    return send({ id: m.id, result: {} })
  }
  if (m.method === 'session/cancel') {
    cancelled = true
    log('cancel')
    if (scenario === 'cancel') finish('cancelled')
    return
  }
  if (m.id !== undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m.error ? { __error: m.error.message ?? 'error' } : (m.result ?? {}))
    waiting.delete(m.id)
  }
})
rl.on('close', () => process.exit(0))
