import fs from 'node:fs'
import path from 'node:path'

export const SIDECAR_BINARY_NAME = 'go-fast-note-sync'

export interface SidecarBinaryResolution {
  path?: string
  error?: string
}

export interface SidecarBinaryLookup {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
}

const binaryName = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? `${SIDECAR_BINARY_NAME}.exe` : SIDECAR_BINARY_NAME

const isExecutable = (candidate: string, platform: NodeJS.Platform): boolean => {
  try {
    if (!fs.statSync(candidate).isFile()) return false
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Locates the Go sync sidecar. Development builds accept an explicit override
 * (`MARKTEXT_SYNC_BINARY`) or a binary under the desktop package's resources;
 * packaged builds look inside the app's resources directory.
 */
export const resolveSidecarBinary = (lookup: SidecarBinaryLookup): SidecarBinaryResolution => {
  const platform = lookup.platform ?? process.platform
  const arch = lookup.arch ?? process.arch
  const env = lookup.env ?? process.env
  const name = binaryName(platform)

  if (platform === 'win32' && arch === 'arm64') {
    return { error: 'Cloud sync is not available for Windows on arm64.' }
  }

  const override = env.MARKTEXT_SYNC_BINARY?.trim()
  if (override) {
    return isExecutable(override, platform)
      ? { path: override }
      : { error: `MARKTEXT_SYNC_BINARY is not an executable file: ${override}` }
  }

  const candidates = lookup.isPackaged
    ? [path.join(lookup.resourcesPath, 'sync', name)]
    : [
      path.join(lookup.appPath, 'resources', 'sync', name),
      path.join(lookup.appPath, 'resources', 'sync-current', name)
    ]
  const existing = candidates.find((candidate) => fs.existsSync(candidate))
  const usable = candidates.find((candidate) => isExecutable(candidate, platform))

  if (usable) return { path: usable }
  if (existing) return { error: `Sync engine is not executable: ${existing}` }
  return {
    error: `Sync engine binary not found (${name}). Reinstall MarkText or set MARKTEXT_SYNC_BINARY.`
  }
}
