import fs from 'node:fs'
import path from 'node:path'
import type {
  SyncDocumentStatus,
  SyncStatus,
  VaultSyncConfig
} from '@shared/types/sync'
import type { SidecarDocumentState } from './sidecarConfig'

const FULL_FILE_HASH_LIMIT = 10 * 1024 * 1024
const FILE_HASH_SAMPLE = 5 * 1024 * 1024

// Mirrors the daemon's internal/hash implementation so local files can be
// compared with the hashes recorded in state.json.
const sumHash = (value: Iterable<number>): string => {
  let sum = 0
  for (const part of value) sum = (Math.imul(sum, 31) + (part | 0)) | 0
  return String(sum)
}

export const hashNoteText = (text: string): string => {
  let sum = 0
  for (let i = 0; i < text.length; i += 1) sum = (Math.imul(sum, 31) + text.charCodeAt(i)) | 0
  return String(sum)
}

export const hashFileBytes = (data: Buffer): string => {
  if (data.length <= FULL_FILE_HASH_LIMIT) return sumHash(data)
  const middle = Math.floor(data.length / 2) - Math.floor(FILE_HASH_SAMPLE / 2)
  const sample = Buffer.concat([
    data.subarray(0, FILE_HASH_SAMPLE),
    data.subarray(middle, middle + FILE_HASH_SAMPLE),
    data.subarray(data.length - FILE_HASH_SAMPLE)
  ])
  return sumHash(sample)
}

export const resolveVaultRelativePath = (vaultRoot: string, pathname: string): string | null => {
  const relative = path.relative(path.resolve(vaultRoot), path.resolve(pathname))
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null
  }
  return relative.split(path.sep).join('/')
}

const normalizeRule = (rule: string): string => rule.replace(/\\/g, '/').replace(/\/+$/, '')

const matchesPathPrefix = (rel: string, rule: string): boolean =>
  rule !== '' && (rel === rule || rel.startsWith(`${rule}/`))

const isFolderExcluded = (rel: string, rule: string): boolean => {
  const normalized = normalizeRule(rule)
  if (matchesPathPrefix(rel, normalized)) return true
  if (!normalized || normalized.includes('/')) return false
  return rel.split('/').includes(normalized)
}

const hasHiddenComponent = (rel: string): boolean =>
  rel.split('/').some((part, index) => part.startsWith('.') && (index !== 0 || part !== '.obsidian'))

export const isExcludedFromSync = (rel: string, config: VaultSyncConfig): boolean => {
  if (hasHiddenComponent(rel)) return true
  const parts = rel.split('/')
  if (
    parts.some((part) => {
      const lower = part.toLowerCase()
      return (
        part.startsWith('._') ||
        lower === '.ds_store' ||
        lower.endsWith('.tmp') ||
        lower.includes('.tmp.') ||
        (part.startsWith('.') && lower.includes('.tmp-'))
      )
    })
  ) {
    return true
  }
  if (config.excludeFolders.some((rule) => isFolderExcluded(rel, rule))) return true
  const ext = path.posix.extname(rel).toLowerCase()
  return config.excludeExtensions.some(
    (rule) => ext !== '' && ext === `.${rule.trim().replace(/^\./, '').toLowerCase()}`
  )
}

export const readDocumentHash = (pathname: string, rel: string): string | null => {
  try {
    if (rel.toLowerCase().endsWith('.md')) {
      return hashNoteText(fs.readFileSync(pathname, 'utf8'))
    }
    return hashFileBytes(fs.readFileSync(pathname))
  } catch {
    return null
  }
}

export interface DocumentSyncEvaluationInput {
  pathname: string
  relativePath: string | null
  dirty: boolean
  config: VaultSyncConfig
  vaultStatus: SyncStatus
  state: SidecarDocumentState
  diskHash: string | null
  pathError?: string
}

export const evaluateDocumentSyncStatus = (
  input: DocumentSyncEvaluationInput
): SyncDocumentStatus => {
  if (!input.pathname) return { state: 'unsynced', reason: 'untitled' }
  if (!input.relativePath) return { state: 'unsynced', reason: 'outsideVault' }
  if (isExcludedFromSync(input.relativePath, input.config)) {
    return { state: 'unsynced', reason: 'excluded' }
  }
  if (input.dirty) return { state: 'unsynced', reason: 'dirty' }
  if (input.diskHash === null) return { state: 'unsynced', reason: 'notSynced' }

  const rel = input.relativePath
  const isNote = rel.toLowerCase().endsWith('.md')
  const pending = isNote
    ? input.state.pendingNotes.has(rel)
    : input.state.pendingFiles.has(rel)
  const syncedHash = input.state.fileHashMap.get(rel)
  const vaultState = input.vaultStatus.state

  if (!pending && syncedHash !== undefined && syncedHash === input.diskHash) {
    return { state: 'synced', reason: 'synced' }
  }
  if (input.pathError) {
    return { state: 'error', reason: 'syncError', lastError: input.pathError }
  }
  if (vaultState === 'error') {
    return {
      state: 'error',
      reason: 'connectionError',
      ...(input.vaultStatus.lastError ? { lastError: input.vaultStatus.lastError } : {})
    }
  }
  if (pending || vaultState === 'syncing') {
    return { state: 'syncing', reason: 'pending' }
  }
  return { state: 'unsynced', reason: 'notSynced' }
}
