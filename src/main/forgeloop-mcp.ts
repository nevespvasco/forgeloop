/**
 * Entry of Forgeloop's own MCP server (ADR-0056). An ACP agent starts it through Electron's binary run as plain Node
 * (`ELECTRON_RUN_AS_NODE`); it is built as `out/main/forgeloop-mcp.mjs` and only forwards calls to the app over a private socket.
 */
import { runForgeloopMcpFromEnv } from '@core/mcp/stdio'

void runForgeloopMcpFromEnv()
