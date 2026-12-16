import { app } from 'electron'
import { IPC } from '@shared/api'
import { isBridgeMethod } from '@shared/bridge-methods'
import { createAppServices } from '@core/app-services'
import { buildMenu } from './menu'
import { createShell, isDev } from './shell'

const APP_NAME = 'Forgeloop'
const shell = createShell({
  appName: APP_NAME,
  // The other app is a separate install (ADR-0093); the button only opens it, or offers its download page (ADR-0111).
  sibling: {
    name: 'Forgeloop Autopilot',
    bundleId: 'dev.forgeloop.autopilot',
    executable: 'forgeloop-autopilot',
    downloadUrl: 'https://github.com/nevespvasco/forgeloop/releases/tag/autopilot-latest'
  }
})

// A second launch focuses the existing window instead of opening a competing data directory.
shell.singleInstance()

shell.start({
  setup: () => app.setName(APP_NAME),
  createServices: (host) => createAppServices(host, { autonomy: 'assisted' }),
  isMethod: isBridgeMethod,
  menu: () => buildMenu(APP_NAME, isDev, (command) => shell.window()?.webContents.send(IPC.menu, command))
})
