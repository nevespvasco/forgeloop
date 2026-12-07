/**
 * Entry of `forgeloop-acp` (ADR-0057): what an editor starts to use Forgeloop as an ACP agent. Built as `out/main/forgeloop-acp.mjs`
 * and run with Electron's binary as plain Node (`ELECTRON_RUN_AS_NODE`); it only relays to the running app.
 */
import { runAcpRelayFromProcess } from '@core/acp-agent/relay'

void runAcpRelayFromProcess()
