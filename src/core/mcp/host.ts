/**
 * The app side of Forgeloop's MCP server (ADR-0056): one private unix socket, in a 0700 folder, where every call must carry a random
 * token. Calls are handled one at a time. What a tool may do is decided by the handler, which only ever sees plain, validated input.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolAnswer, ToolQuestion } from './stdio'

/** How to start the stdio script: Electron's own binary run as plain Node, and the bundled script. */
export interface McpLauncher {
  execPath: string
  script: string
}

/** What `session/new.mcpServers` takes for a stdio server. */
export interface McpServerSpec {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

export type ToolHandler = (tool: string, input: unknown) => Promise<ToolAnswer>

export interface ForgeloopMcp {
  server: McpServerSpec
  close(): Promise<void>
}

const MAX_CALL_CHARS = 1024 * 1024

function sameToken(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function startForgeloopMcp(launcher: McpLauncher, handler: ToolHandler): Promise<ForgeloopMcp> {
  const dir = await mkdtemp(join(tmpdir(), 'fl-mcp-'))
  await chmod(dir, 0o700)
  const socketPath = join(dir, 's')
  const token = randomBytes(24).toString('hex')
  const sockets = new Set<Socket>()
  let queue: Promise<unknown> = Promise.resolve()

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
      if (buffer.length > MAX_CALL_CHARS) return void socket.destroy()
      const end = buffer.indexOf('\n')
      if (end === -1) return
      handled = true
      let question: Partial<ToolQuestion>
      try {
        question = JSON.parse(buffer.slice(0, end)) as Partial<ToolQuestion>
      } catch {
        return void socket.destroy()
      }
      if (!question || typeof question !== 'object' || !sameToken(question.token, token) || typeof question.tool !== 'string') return void socket.destroy()
      const { tool, input } = question as ToolQuestion
      const reply = (answer: ToolAnswer): void => void (!socket.destroyed && socket.end(`${JSON.stringify(answer)}\n`))
      const run = queue.then(() => handler(tool, input))
      queue = run.catch(() => undefined)
      run.then(reply, () => reply({ ok: false, error: 'The request was cancelled.' }))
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
    return {
      server: {
        name: 'forgeloop',
        command: launcher.execPath,
        args: [launcher.script],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'FORGELOOP_MCP_SOCKET', value: socketPath },
          { name: 'FORGELOOP_MCP_TOKEN', value: token }
        ]
      },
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
