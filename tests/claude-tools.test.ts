import { describe, expect, it } from 'vitest'
import type { AgentToolCall } from '@shared/domain'
import { ClaudeStreamParser } from '../src/core/providers/claude-stream'
import { ClaudeToolLog, MAX_CALLS, MAX_CHANGE, MAX_DETAIL, MAX_TOOL_INPUT, MAX_TOOL_OUTPUT } from '../src/core/providers/claude-tools'

const use = (id: string, name: string, input: unknown) => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 5 } } })
const result = (id: string, content: unknown, is_error?: boolean) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error === undefined ? {} : { is_error }) }] } })
const one = (log: ClaudeToolLog, line: unknown): AgentToolCall => log.read(line)[0] as AgentToolCall

describe('what the Claude CLI did', () => {
  it('pairs a command with what it printed', () => {
    const log = new ClaudeToolLog('/w')
    expect(one(log, use('a', 'Bash', { command: 'npm test\nnpm run lint', description: 'Tests' }))).toEqual({ id: 'a', title: 'npm test npm run lint', kind: 'execute', status: 'in_progress', input: 'npm test\nnpm run lint' })
    expect(one(log, result('a', [{ type: 'text', text: '\u001b[31m1 failed\u001b[0m' }], true))).toMatchObject({ id: 'a', status: 'failed', output: '1 failed', input: 'npm test\nnpm run lint' })
    expect(log.read(result('a', 'again'))).toEqual([])
    expect(log.read(result('unknown', 'x'))).toEqual([])
  })
  it('names files from the working folder and keeps the change once, at the end', () => {
    const log = new ClaudeToolLog('/w')
    const started = one(log, use('a', 'Edit', { file_path: '/w/src/a.ts', old_string: 'one', new_string: 'two' }))
    expect(started).toEqual({ id: 'a', title: 'src/a.ts', kind: 'edit', status: 'in_progress', locations: ['src/a.ts'] })
    expect(one(log, result('a', 'ok')).diffs).toEqual([{ path: 'src/a.ts', oldText: 'one', newText: 'two' }])
    expect(one(log, use('b', 'Read', { file_path: '/elsewhere/b.ts' })).title).toBe('/elsewhere/b.ts')
  })
  it('does not keep what a file that was read holds', () => {
    const log = new ClaudeToolLog()
    log.read(use('a', 'Read', { file_path: 'src/a.ts' }))
    expect(one(log, result('a', 'const x = 1'))).not.toHaveProperty('output')
  })
  it('masks secrets and keeps nothing of a credential file, however it was opened', () => {
    const log = new ClaudeToolLog('/w')
    const token = `ghp_${'a1'.repeat(18)}`
    expect(one(log, use('a', 'Bash', { command: `curl -H "Authorization: Bearer ${token}" x` })).input).not.toContain(token)
    expect(one(log, result('a', `API_KEY=${token}`)).output).not.toContain(token)
    log.read(use('b', 'Bash', { command: 'cat ./.env.local | head' }))
    expect(one(log, result('b', 'PLAIN=hello-there')).output).not.toContain('hello-there')
    for (const [i, command] of ['cat /w/deep/.env', 'cat .env', 'openssl rsa -in ~/keys/server.pem', `echo ${'x '.repeat(30_000)}; cat .env`].entries()) {
      log.read(use(`s${i}`, 'Bash', { command }))
      expect(one(log, result(`s${i}`, 'PLAIN=hello-there')).output, command.slice(0, 40)).toContain('Not kept')
    }
    log.read(use('ok', 'Bash', { command: 'cat .env.example' }))
    expect(one(log, result('ok', 'PLAIN=hello-there')).output).toContain('hello-there')
    log.read(use('c', 'Write', { file_path: '/w/.env', content: 'PLAIN=hello-there' }))
    expect(JSON.stringify(one(log, result('c', 'PLAIN=hello-there', true)))).not.toContain('hello-there')
  })
  it('caps every text, the number of calls and all of it together', () => {
    const log = new ClaudeToolLog()
    const big = 'line of text\n'.repeat(50_000)
    expect(one(log, use('a', 'Bash', { command: big })).input?.length).toBeLessThanOrEqual(MAX_TOOL_INPUT + 1)
    log.read(use('p', 'Bash', { command: 'npm test' }))
    const end = one(log, result('p', `${big}the end`))
    expect(end.output?.length).toBeLessThanOrEqual(MAX_TOOL_OUTPUT + 1)
    expect(end.output?.endsWith('the end')).toBe(true)
    log.read(use('w', 'Write', { file_path: 'a.ts', content: big }))
    expect(one(log, result('w', 'ok')).diffs?.[0]?.newText.length).toBeLessThanOrEqual(MAX_CHANGE + 1)
    let kept = 0
    let calls = 0
    for (let i = 0; i < MAX_CALLS + 50; i++) {
      const started = log.read(use(`n${i}`, 'Bash', { command: big }))
      calls += started.length
      kept += (started[0]?.input ?? '').length
    }
    expect(calls).toBe(MAX_CALLS - 3)
    expect(kept).toBeLessThanOrEqual(MAX_DETAIL)
  })
  it('reads a long command full of different words quickly: it runs while the answer streams', () => {
    const log = new ClaudeToolLog()
    const words = Array.from({ length: 8000 }, (_, i) => `w${i}`).join(' ')
    const from = performance.now()
    log.read(use('a', 'Bash', { command: words.slice(0, 49_000) }))
    log.read(result('a', 'a'.repeat(900_000)))
    expect(performance.now() - from).toBeLessThan(1000)
  })
  it('drops blocks that do not fit, and the turn still counts', () => {
    const parser = new ClaudeStreamParser({ reportCost: true })
    const lines = [
      { type: 'assistant', message: { model: 'claude-x', content: 'not a list', usage: { input_tokens: 40 } } },
      { type: 'assistant', message: { content: [null, 7, { type: 'tool_use', id: 3 }, { type: 'text', text: 'I will look first.' }, { type: 'tool_use', id: 'a', name: 'Grep', input: 'odd' }] } },
      { type: 'user', message: { content: 'hello' } },
      { type: 'result', result: 'The answer', usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: { x: { contextWindow: 200 } } }
    ]
    const chunks = [...parser.push(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'), ...parser.end()]
    // What the agent says between its tools never becomes part of the answer.
    expect(chunks.filter((c) => c.type === 'text')).toEqual([{ type: 'text', text: 'The answer' }])
    expect(chunks.filter((c) => c.type === 'tool')).toEqual([{ type: 'tool', call: { id: 'a', title: 'Grep', kind: 'search', status: 'in_progress' } }])
    expect(chunks.find((c) => c.type === 'context')).toMatchObject({ used: 40, size: 200 })
  })
})
