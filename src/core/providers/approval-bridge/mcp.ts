/**
 * The stdio side of the approval bridge (ADR-0034).
 *
 * The Claude CLI starts this as an MCP server (`--permission-prompt-tool`) and asks it about every tool call it has no
 * rule for. It does not decide anything: it forwards the question over a unix socket to the app, waits for the user's
 * answer and hands it back. Anything that goes wrong answers "deny", so the bridge fails closed.
 *
 * This file is bundled on its own and run with `ELECTRON_RUN_AS_NODE`: it imports only `node:*` and shares no runtime
 * code with the rest of core (`server.ts` imports its types only).
 */
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'

/** One question, as a JSON line on the socket. */
export interface BridgeQuestion {
  token: string
  tool: string
  input: unknown
}

/** The answer, as a JSON line. */
export type BridgeAnswer = { allow: true } | { allow: false; message: string }

export type AskFn = (tool: string, input: unknown) => Promise<BridgeAnswer>

const MAX_LINE_CHARS = 2 * 1024 * 1024
const PROTOCOL_FALLBACK = '2024-11-05'

type JsonRpcId = string | number | null
interface JsonRpcRequest {
  jsonrpc?: string
  id?: JsonRpcId
  method?: unknown
  params?: unknown
}

const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

const APPROVE_TOOL = {
  name: 'approve',
  description: 'Asks the person running Forgeloop whether a tool call may go ahead.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string', description: 'The tool that wants to run.' },
      input: { type: 'object', description: 'What it wants to run it with.' },
      tool_use_id: { type: 'string' }
    },
    required: ['tool_name', 'input']
  }
}

/** Handles one JSON-RPC message. Returns the response, or `undefined` for a notification. */
export function createMcpHandler(ask: AskFn): (message: unknown) => Promise<unknown | undefined> {
  const reply = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0', id, result })
  const fail = (id: JsonRpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

  return async (message) => {
    const request = object(message) as JsonRpcRequest
    const hasId = request.id !== undefined
    const id: JsonRpcId = hasId ? (request.id as JsonRpcId) : null
    const method = typeof request.method === 'string' ? request.method : ''

    switch (method) {
      case 'initialize': {
        const asked = object(request.params).protocolVersion
        return reply(id, {
          protocolVersion: typeof asked === 'string' ? asked : PROTOCOL_FALLBACK,
          capabilities: { tools: {} },
          serverInfo: { name: 'forgeloop-approval', version: '1' }
        })
      }
      case 'ping':
        return hasId ? reply(id, {}) : undefined
      case 'tools/list':
        return reply(id, { tools: [APPROVE_TOOL] })
      case 'tools/call': {
        const params = object(request.params)
        if (params.name !== 'approve') return fail(id, -32602, 'Unknown tool.')
        const args = object(params.arguments)
        const tool = typeof args.tool_name === 'string' && args.tool_name ? args.tool_name : 'unknown'
        let answer: BridgeAnswer
        try {
          answer = await ask(tool, args.input)
        } catch {
          answer = { allow: false, message: 'Forgeloop could not be reached, so the request was refused.' }
        }
        const verdict =
          answer.allow === true
            ? { behavior: 'allow', updatedInput: object(args.input) }
            : { behavior: 'deny', message: answer.message || 'The user refused this.' }
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(verdict) }] })
      }
      default:
        // Notifications (no id) get no answer; an unknown request does.
        return hasId ? fail(id, -32601, 'Method not found.') : undefined
    }
  }
}

/** Reads newline-delimited JSON-RPC from `input` and writes the responses to `output`. Resolves when `input` ends. */
export async function runMcpStdio(input: Readable, output: Writable, ask: AskFn): Promise<void> {
  const handle = createMcpHandler(ask)
  const lines = createInterface({ input, crlfDelay: Infinity })
  const inFlight = new Set<Promise<void>>()
  lines.on('line', (line) => {
    if (!line.trim() || line.length > MAX_LINE_CHARS) return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } })}\n`)
      return
    }
    const task = handle(message)
      .then((response) => {
        if (response !== undefined) output.write(`${JSON.stringify(response)}\n`)
      })
      .catch(() => undefined)
      .finally(() => inFlight.delete(task))
    inFlight.add(task)
  })
  await new Promise<void>((resolve) => lines.once('close', resolve))
  await Promise.all(inFlight)
}

/** Asks the app over its unix socket. Anything unexpected (no socket, no answer, a malformed answer) is a denial. */
export function socketAsk(socketPath: string, token: string): AskFn {
  return (tool, input) =>
    new Promise<BridgeAnswer>((resolve) => {
      let settled = false
      const done = (answer: BridgeAnswer) => {
        if (settled) return
        settled = true
        socket.destroy()
        resolve(answer)
      }
      const socket = createConnection(socketPath)
      let buffer = ''
      socket.setEncoding('utf8')
      socket.on('connect', () => {
        const question: BridgeQuestion = { token, tool, input }
        socket.write(`${JSON.stringify(question)}\n`)
      })
      socket.on('data', (chunk: string) => {
        buffer += chunk
        if (buffer.length > MAX_LINE_CHARS) return done({ allow: false, message: 'The answer was too large.' })
        const end = buffer.indexOf('\n')
        if (end === -1) return
        try {
          const answer = object(JSON.parse(buffer.slice(0, end)))
          if (answer.allow === true) done({ allow: true })
          else done({ allow: false, message: typeof answer.message === 'string' && answer.message ? answer.message : 'The user refused this.' })
        } catch {
          done({ allow: false, message: 'The answer was not understood, so the request was refused.' })
        }
      })
      socket.on('error', () => done({ allow: false, message: 'Forgeloop could not be reached, so the request was refused.' }))
      socket.on('close', () => done({ allow: false, message: 'Forgeloop closed the connection before answering.' }))
    })
}

/** The entry point of the bundled script: the socket and token come from the environment the app put in the MCP config. */
export function runBridgeFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const socketPath = env.FORGELOOP_BRIDGE_SOCKET
  const token = env.FORGELOOP_BRIDGE_TOKEN
  const ask: AskFn =
    socketPath && token ? socketAsk(socketPath, token) : async () => ({ allow: false, message: 'The approval bridge is not configured.' })
  return runMcpStdio(process.stdin, process.stdout, ask)
}
