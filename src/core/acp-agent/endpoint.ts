/**
 * The app side of `forgeloop-acp` (ADR-0057): a unix socket in a private folder where a client must first show a random token, then
 * speaks ACP. The socket path and token are written, readable by the owner only, to a small file the relay reads. Nothing listens
 * on the network, and the endpoint exists only while the setting is on.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import type { McpLauncher } from '../mcp/host'
import { serveAcpAgent, type AgentBackend } from './server'

export const ENDPOINT_FILE = 'acp-agent.json'
const MAX_CONNECTIONS = 4
const MAX_HELLO_BYTES = 1024
const MAX_MESSAGE_BYTES = 1024 * 1024
const HELLO_TIMEOUT_MS = 5000

export interface AcpEndpointFile {
  socket: string
  token: string
  pid: number
  /** How a client starts the relay: Electron's binary run as Node, and the bundled script. */
  launch?: { command: string; args: string[]; env: Record<string, string> }
}

export interface AcpEndpoint {
  file: string
  close(): Promise<void>
}

const sameToken = (given: unknown, expected: string): boolean => {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function startAcpEndpoint(options: { dataDir: string; backend: AgentBackend; launcher?: McpLauncher }): Promise<AcpEndpoint> {
  const dir = await mkdtemp(join(tmpdir(), 'fl-acp-'))
  await chmod(dir, 0o700)
  const socketPath = join(dir, 's')
  const token = randomBytes(24).toString('hex')
  const file = join(options.dataDir, ENDPOINT_FILE)
  const sockets = new Set<Socket>()

  const server: Server = createServer((socket) => {
    if (sockets.size >= MAX_CONNECTIONS) return void socket.destroy()
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)
    let hello = Buffer.alloc(0)
    const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS)
    const onData = (chunk: Buffer): void => {
      hello = Buffer.concat([hello, chunk])
      if (hello.length > MAX_HELLO_BYTES + 65536) return void socket.destroy()
      const end = hello.indexOf(10)
      if (end === -1) {
        if (hello.length > MAX_HELLO_BYTES) socket.destroy()
        return
      }
      clearTimeout(timer)
      socket.pause()
      socket.removeListener('data', onData)
      let given: unknown
      try {
        given = (JSON.parse(hello.subarray(0, end).toString('utf8')) as { token?: unknown }).token
      } catch {
        return void socket.destroy()
      }
      if (!sameToken(given, token)) return void socket.destroy()
      const rest = hello.subarray(end + 1)
      if (rest.length) socket.unshift(rest)
      const stream = acp.ndJsonStream(Writable.toWeb(socket) as WritableStream<Uint8Array>, Readable.toWeb(socket) as ReadableStream<Uint8Array>, { maxMessageBytes: MAX_MESSAGE_BYTES })
      serveAcpAgent(stream, options.backend).catch(() => undefined).finally(() => socket.destroy())
    }
    socket.on('data', onData)
    socket.on('close', () => clearTimeout(timer))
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
    const contents: AcpEndpointFile = {
      socket: socketPath,
      token,
      pid: process.pid,
      ...(options.launcher ? { launch: { command: options.launcher.execPath, args: [options.launcher.script, '--endpoint', file], env: { ELECTRON_RUN_AS_NODE: '1' } } } : {})
    }
    await writeFile(file, JSON.stringify(contents), { mode: 0o600 })
    await chmod(file, 0o600)
  } catch (error) {
    server.close()
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  return {
    file,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(file, { force: true })
      await rm(dir, { recursive: true, force: true })
    }
  }
}
