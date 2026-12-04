import { Menu, type MenuItemConstructorOptions } from 'electron'
import type { MenuCommand } from '@shared/api'

export function buildMenu(appName: string, dev: boolean, send: (command: MenuCommand) => void): Menu {
  const mac = process.platform === 'darwin'
  const cmd = (label: string, command: MenuCommand, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => send(command)
  })

  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: appName,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              cmd('Settings…', 'open-settings', 'Command+,'),
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        cmd('New Factory', 'new-factory', 'CommandOrControl+N'),
        cmd('Import Factory…', 'import-factory', 'CommandOrControl+Shift+I'),
        ...(mac ? [] : [{ type: 'separator' as const }, cmd('Settings…', 'open-settings', 'Control+,')]),
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        cmd('Command Palette…', 'open-palette', 'CommandOrControl+K'),
        cmd('Toggle Theme', 'toggle-theme', 'CommandOrControl+Shift+L'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(dev ? [{ type: 'separator' as const }, { role: 'reload' as const }, { role: 'toggleDevTools' as const }] : [])
      ]
    },
    { role: 'windowMenu' }
  ]
  return Menu.buildFromTemplate(template)
}
