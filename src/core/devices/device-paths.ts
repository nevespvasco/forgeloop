import type { DeviceStepConfig } from '@shared/domain'
import { AppError } from '../errors'
import { resolveProjectPath } from '../project-files'
import { isExecutable } from './tools'
import type { DevicePaths } from './device-step'

/**
 * Finds the project files the step's actions use, confined to the project folder (realpath, no symbolic links). A file an
 * earlier step builds is looked for now, after that step ran, and before the device boots, so a missing file never costs a boot.
 */
export async function resolveDevicePaths(config: DeviceStepConfig, projectPath: string | undefined): Promise<DevicePaths> {
  const paths: DevicePaths = {}
  const wantsTests = config.platform === 'android' ? config.test?.android : config.test?.ios
  if (!config.install && !wantsTests) return paths
  if (!projectPath) throw new AppError('This device step installs an app or runs tests, so it needs a project folder. Choose one in Setup → Project.', 'config')
  const within = async <T>(what: string, work: Promise<T>): Promise<T> =>
    work.catch((error: unknown) => {
      throw new AppError(`${what}: ${error instanceof Error ? error.message : String(error)}`, 'not-found')
    })
  if (config.install) paths.install = await within('Install', resolveProjectPath(projectPath, config.install.path, config.platform === 'ios' ? 'directory' : 'file'))
  if (config.platform === 'android' && config.test?.android) {
    paths.gradlew = await within('Tests', resolveProjectPath(projectPath, 'gradlew', 'file').catch(() => {
      throw new Error('This project has no gradlew in its root folder. Add the Gradle wrapper (run `gradle wrapper`).')
    }))
    if (!isExecutable(paths.gradlew)) throw new AppError('Tests: gradlew is not executable. Run `chmod +x gradlew` in the project.', 'config')
  }
  if (config.platform === 'ios' && config.test?.ios) paths.container = await within('Tests', resolveProjectPath(projectPath, config.test.ios.container, 'directory'))
  return paths
}
