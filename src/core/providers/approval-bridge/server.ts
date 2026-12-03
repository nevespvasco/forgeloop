/**
 * The app side of the approval bridge (ADR-0034): one private unix socket per model call that has command access.
 *
 * The socket lives in a fresh 0700 folder and every question must carry a random token, so another process cannot
 * answer for the user or ask on the app's behalf. Questions are answered one at a time: a step has one open
 * approval at once, which is what the run's gate bookkeeping assumes.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PERMISSION_SERVER } from '../command-access'
import type { BridgeAnswer, BridgeQuestion } from './mcp'

/** How to start the stdio script: Electron's own binary run as plain Node, and the bundled script. */
export interface BridgeLauncher {
  execPath: string
  script: string
}

export type BridgeHandler = (tool: string, input: unknown) => Promise<{ allow: true } | { allow: false; reason?: string }>

export interface ApprovalBridge {
  /** The MCP config file to pass to `--mcp-config`. */
  mcpConfigFile: string
  close(): Promise<void>
}

const MAX_QUESTION_CHARS = 2 * 1024 * 1024

function sameToken(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function startApprovalBridge(launcher: BridgeLauncher, handler: BridgeHandler): Promise<ApprovalBridge> {
  const dir = await mkdtemp(join(tmpdir(), 'fl-'))
  await chmod(dir, 0o700)
  const socketPath = join(dir, 's')
  const token = randomBytes(24).toString('hex')
  const sockets = new Set<Socket>()
  let queue: Promise<unknown> = Promise.resolve()

  const answer = (socket: Socket, reply: BridgeAnswer) => {
    if (!socket.destroyed) socket.end(`${JSON.stringify(reply)}\n`)
  }

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)
    socket.setEncoding('utf8')
    let buffer = ''
    let handled = false
    socket.on('data', (chunk: string) => {
      if (handled) return
      buffer += chunk
      if (buffer.length > MAX_QUESTION_CHARS) return void socket.destroy()
      const end = buffer.indexOf('\n')
      if (end === -1) return
      handled = true
      let question: Partial<BridgeQuestion>
      try {
        question = JSON.parse(buffer.slice(0, end)) as Partial<BridgeQuestion>
      } catch {
        return void socket.destroy()
      }
      if (!question || typeof question !== 'object' || !sameToken(question.token, token) || typeof question.tool !== 'string') return void socket.destroy()
      const { tool, input } = question as BridgeQuestion
      const run = queue.then(() => handler(tool, input))
      queue = run.catch(() => undefined)
      run.then(
        (verdict) => answer(socket, verdict.allow ? { allow: true } : { allow: false, message: verdict.reason || 'The user refused this.' }),
        () => answer(socket, { allow: false, message: 'The request was cancelled.' })
      )
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await chmod(socketPath, 0o600)
    const mcpConfigFile = join(dir, 'mcp.json')
    const config = {
      mcpServers: {
        [PERMISSION_SERVER]: {
          command: launcher.execPath,
          args: [launcher.script],
          env: { ELECTRON_RUN_AS_NODE: '1', FORGELOOP_BRIDGE_SOCKET: socketPath, FORGELOOP_BRIDGE_TOKEN: token }
        }
      }
    }
    await writeFile(mcpConfigFile, JSON.stringify(config), { mode: 0o600 })
    return {
      mcpConfigFile,
      close: async () => {
        for (const socket of sockets) socket.destroy()
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await rm(dir, { recursive: true, force: true })
      }
    }
  } catch (error) {
    server.close()
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}
