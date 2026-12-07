/**
 * `forgeloop-acp` (ADR-0057): the program an editor starts to talk to Forgeloop. It is only a pipe between the editor's stdin and
 * stdout and the running app's private socket; it holds no rights and no secrets. Without the app it says so and stops.
 *
 * Bundled alone and run with `ELECTRON_RUN_AS_NODE`: it imports only `node:*`.
 */
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Readable, Writable } from 'node:stream'

export interface RelayEnv {
  stdin: Readable
  stdout: Writable
  stderr: Writable
}

/** `--endpoint <file>` or `FORGELOOP_ACP_ENDPOINT`. */
export function endpointFromArgs(argv: string[], env: NodeJS.ProcessEnv): string | undefined {
  const at = argv.indexOf('--endpoint')
  return (at !== -1 ? argv[at + 1] : undefined) ?? env.FORGELOOP_ACP_ENDPOINT
}

export async function runAcpRelay(endpointFile: string | undefined, io: RelayEnv): Promise<number> {
  const fail = (message: string): number => (io.stderr.write(`forgeloop-acp: ${message}\n`), 1)
  if (!endpointFile) return fail('no endpoint file. Pass --endpoint <acp-agent.json> (it is in Forgeloop’s data folder once the ACP agent setting is on).')
  let socketPath: string
  let token: string
  try {
    const file = JSON.parse(await readFile(endpointFile, 'utf8')) as { socket?: unknown; token?: unknown }
    if (typeof file.socket !== 'string' || typeof file.token !== 'string') throw new Error('bad file')
    socketPath = file.socket
    token = file.token
  } catch {
    return fail('Forgeloop is not listening. Open Forgeloop and turn on Settings → General → Use Forgeloop from editors (ACP).')
  }
  return new Promise<number>((resolve) => {
    const socket = createConnection(socketPath)
    let connected = false
    socket.on('connect', () => {
      connected = true
      socket.write(`${JSON.stringify({ token })}\n`)
      io.stdin.pipe(socket)
      socket.pipe(io.stdout, { end: false })
    })
    socket.on('error', () => resolve(connected ? 1 : fail('could not reach Forgeloop. Is it open?')))
    socket.on('close', () => resolve(connected ? 0 : 1))
    io.stdin.on('end', () => socket.end())
  })
}

export async function runAcpRelayFromProcess(): Promise<void> {
  const code = await runAcpRelay(endpointFromArgs(process.argv.slice(2), process.env), { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr })
  process.exit(code)
}
