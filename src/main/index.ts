import { mkdir } from 'node:fs/promises'
import { BrowserWindow, Menu, app } from 'electron'
import { IPC } from '@shared/api'
import { isBridgeMethod } from '@shared/bridge-methods'
import { createAppServices, type AppServices } from '@core/app-services'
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

let services: AppServices | null = null

// A second launch focuses the existing window instead of opening a competing data directory.
shell.singleInstance()

app.whenReady().then(async () => {
  app.setName(APP_NAME)
  shell.hardenSession()
  const host = shell.createHost()
  await mkdir(host.dataDir, { recursive: true })
  services = createAppServices(host, { autonomy: 'assisted' })
  // Start recovery and the window together: the renderer loads and paints while the run index is read, and
  // every IPC call waits for `ready`, so first paint no longer depends on how much history there is.
  const ready = services.init()
  void ready.catch(() => undefined) // reported through the IPC handler and the await below, never as an unhandled rejection
  shell.registerIpc(services, ready, isBridgeMethod)
  Menu.setApplicationMenu(buildMenu(APP_NAME, isDev, (command) => shell.window()?.webContents.send(IPC.menu, command)))
  await shell.createWindow()
  await ready

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void shell.createWindow()
  })
})

app.on('before-quit', () => services?.shutdown())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
