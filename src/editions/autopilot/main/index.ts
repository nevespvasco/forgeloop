import { BrowserWindow, Menu, app } from 'electron'
import { createAutopilotServices } from '@core/editions/autopilot/services'
import { AUTOPILOT_BRIDGE_METHODS } from '@autopilot/shared/bridge-methods'
import { isMethodIn } from '@shared/bridge-methods'
import { createShell } from '../../../main/shell'

/**
 * Forgeloop Autopilot (ADR-0093): its own app, its own data folder and its own bridge table. It shares the hardened window,
 * the keychain cipher and the services of the assisted app, and nothing of its settings, projects or keys.
 */
const APP_NAME = 'Forgeloop Autopilot'
const WORK_CHANGED = 'autopilot:work-changed'
// A separate folder under the same Electron user-data root, so the two apps never open each other's files.
app.setName(APP_NAME)
const shell = createShell({
  appName: APP_NAME,
  acpRelay: false,
  iconFolder: 'autopilot/icons',
  // The other app is a separate install (ADR-0093); the button only opens it, or offers its download page (ADR-0111).
  sibling: {
    name: 'Forgeloop',
    bundleId: 'dev.forgeloop.app',
    executable: 'forgeloop',
    downloadUrl: 'https://github.com/nevespvasco/forgeloop/releases/latest'
  }
})

shell.singleInstance()

shell.start({
  extendHost: (base) => ({
    ...base,
    publishWorkChanged() {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(WORK_CHANGED)
    }
  }),
  createServices: (host) => createAutopilotServices(host),
  isMethod: (method) => isMethodIn(AUTOPILOT_BRIDGE_METHODS, method),
  menu: () => Menu.buildFromTemplate([...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []), { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }])
})
