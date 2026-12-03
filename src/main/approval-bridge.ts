/**
 * Entry of the approval script (ADR-0034). The Claude CLI starts it as an MCP server, through Electron's own binary run
 * as plain Node (`ELECTRON_RUN_AS_NODE`). It is built as its own file, `out/main/approval-bridge.mjs`, and does nothing
 * but forward the CLI's permission questions to the app over a private socket.
 */
import { runBridgeFromEnv } from '@core/providers/approval-bridge/mcp'

void runBridgeFromEnv()
