import fs from 'node:fs'
import path from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import type { VaultSyncConfig } from '@shared/types/sync'

export const VAULT_CONFIG_DIR = '.marktext'
export const VAULT_CONFIG_NAME = 'vault.json'
export const VAULT_CONFIG_VERSION = 1

// Tokens are scoped to the client type they were issued for, so a mismatch is
// rejected by the server as an unauthorized client.
export const DEFAULT_CLIENT_TYPE = 'MarkText'

const DEFAULT_EXCLUDE_FOLDERS = ['.git', 'node_modules', '.marktext']
const DEFAULT_EXCLUDE_EXTENSIONS: string[] = []

export const vaultConfigPath = (vaultRoot: string): string =>
  path.join(vaultRoot, VAULT_CONFIG_DIR, VAULT_CONFIG_NAME)

export const defaultVaultSyncConfig = (vaultRoot: string): VaultSyncConfig => ({
  enabled: false,
  serverUrl: '',
  clientType: DEFAULT_CLIENT_TYPE,
  vault: path.basename(vaultRoot),
  excludeFolders: [...DEFAULT_EXCLUDE_FOLDERS],
  excludeExtensions: [...DEFAULT_EXCLUDE_EXTENSIONS]
})

export interface VaultSyncConfigRead {
  config: VaultSyncConfig
  error?: string
}

const asString = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value.trim() : fallback

const asBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback

const asStringList = (value: unknown, fallback: string[]): string[] => {
  if (!Array.isArray(value)) return fallback
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

/**
 * v1 stored exclusion globs. The Go sync engine only understands literal
 * folder paths and file extensions, so simple globs are translated and
 * unsupported patterns are dropped.
 */
export const convertExcludePatterns = (
  patterns: string[]
): Pick<VaultSyncConfig, 'excludeFolders' | 'excludeExtensions'> => {
  const folders: string[] = []
  const extensions: string[] = []
  const seenFolders = new Set<string>()
  const seenExtensions = new Set<string>()

  for (const raw of patterns) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim().replace(/\\/g, '/')
    if (!trimmed) continue

    const withoutPrefix = trimmed.replace(/^\.\//, '').replace(/^\*\*\//, '')
    const extensionMatch = /^\*\.([^./*?[\]]+)$/.exec(withoutPrefix)
    if (extensionMatch) {
      const extension = extensionMatch[1]
      if (!seenExtensions.has(extension)) {
        seenExtensions.add(extension)
        extensions.push(extension)
      }
      continue
    }

    const folder = withoutPrefix
      .replace(/\/\*\*$/, '')
      .replace(/\/+$/, '')
      .trim()

    if (!folder || /[*?[\]]/.test(folder)) continue

    if (!seenFolders.has(folder)) {
      seenFolders.add(folder)
      folders.push(folder)
    }
  }

  return { excludeFolders: folders, excludeExtensions: extensions }
}

/**
 * Reads the vault-scoped settings. A damaged file never falls back to an
 * enabled state: sync only starts from explicit, valid user configuration.
 */
export const readVaultSyncConfig = (vaultRoot: string): VaultSyncConfigRead => {
  const defaults = defaultVaultSyncConfig(vaultRoot)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(vaultConfigPath(vaultRoot), 'utf8'))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT'
      ? { config: defaults }
      : { config: defaults, error: `Cannot read ${VAULT_CONFIG_NAME}: ${String(error)}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config: defaults, error: `${VAULT_CONFIG_NAME} is not a JSON object` }
  }
  const input = parsed as { sync?: unknown }
  if (input.sync === undefined) return { config: { ...defaults, enabled: false } }
  if (!input.sync || typeof input.sync !== 'object' || Array.isArray(input.sync)) {
    return { config: { ...defaults, enabled: false }, error: 'sync must be a JSON object' }
  }
  const sync = input.sync as Record<string, unknown>
  const hasLists = Array.isArray(sync.excludeFolders) || Array.isArray(sync.excludeExtensions)
  let migrated: Pick<VaultSyncConfig, 'excludeFolders' | 'excludeExtensions'>
  if (hasLists) {
    migrated = {
      excludeFolders: asStringList(sync.excludeFolders, defaults.excludeFolders),
      excludeExtensions: asStringList(sync.excludeExtensions, defaults.excludeExtensions)
    }
  } else {
    const legacyPatterns = Array.isArray(sync.excludePatterns)
      ? sync.excludePatterns.filter((entry): entry is string => typeof entry === 'string')
      : defaults.excludeFolders
    migrated = convertExcludePatterns(legacyPatterns)
  }
  return {
    config: {
      enabled: asBoolean(sync.enabled, defaults.enabled),
      serverUrl: asString(sync.serverUrl, defaults.serverUrl),
      clientType: asString(sync.clientType, defaults.clientType) || DEFAULT_CLIENT_TYPE,
      vault: asString(sync.vault, defaults.vault) || defaults.vault,
      excludeFolders: migrated.excludeFolders,
      excludeExtensions: migrated.excludeExtensions
    }
  }
}

/**
 * Applies a renderer patch to an existing config, coercing every field so a
 * malformed IPC payload cannot write an invalid file.
 */
export const mergeVaultSyncConfig = (
  current: VaultSyncConfig,
  patch: Partial<VaultSyncConfig>
): VaultSyncConfig => ({
  enabled: asBoolean(patch.enabled, current.enabled),
  serverUrl: asString(patch.serverUrl, current.serverUrl),
  clientType: asString(patch.clientType, current.clientType) || DEFAULT_CLIENT_TYPE,
  vault: asString(patch.vault, current.vault) || current.vault,
  excludeFolders: asStringList(patch.excludeFolders, current.excludeFolders),
  excludeExtensions: asStringList(patch.excludeExtensions, current.excludeExtensions)
})

/**
 * Writes only the sync section, preserving unrelated top-level sections and
 * keys inside `sync` so future vault-scoped settings can share this file.
 */
export const writeVaultSyncConfig = (vaultRoot: string, config: VaultSyncConfig): void => {
  const filePath = vaultConfigPath(vaultRoot)
  let existing: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>
    }
  } catch {
    /* first write or unreadable file: start a fresh document */
  }
  const existingSync =
    existing.sync && typeof existing.sync === 'object' && !Array.isArray(existing.sync)
      ? (existing.sync as Record<string, unknown>)
      : {}
  const restSync = { ...existingSync }
  delete restSync.excludePatterns
  delete restSync.conflictStrategy
  const document = {
    version: VAULT_CONFIG_VERSION,
    ...existing,
    sync: { ...restSync, ...config }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileAtomic.sync(filePath, `${JSON.stringify(document, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
}
