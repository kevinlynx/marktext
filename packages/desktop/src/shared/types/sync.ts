/** Cloud note sync against a fast-note-sync-service compatible server. */

/** Vault-scoped sync settings persisted in `<vault>/.marktext/vault.json`. */
export interface VaultSyncConfig {
  enabled: boolean
  serverUrl: string
  clientType: string
  vault: string
  excludeFolders: string[]
  excludeExtensions: string[]
}

/** What the settings page needs to render one editor window's vault. */
export interface SyncVaultContext {
  vaultRoot: string | null
  config: VaultSyncConfig | null
  status: SyncStatus
  configError?: string
}

export type SyncConnectionState =
  'disabled' | 'disconnected' | 'connecting' | 'connected' | 'syncing' | 'error'

export interface SyncStatus {
  state: SyncConnectionState
  message: string
  lastSyncedAt?: number
  lastError?: string
}

export type SyncDocumentState = 'synced' | 'syncing' | 'unsynced' | 'error'

export type SyncDocumentReason =
  | 'synced'
  | 'pending'
  | 'notSynced'
  | 'dirty'
  | 'untitled'
  | 'outsideVault'
  | 'excluded'
  | 'connectionError'
  | 'syncError'

/** Per-document sync status derived from the daemon state file and vault status. */
export interface SyncDocumentStatus {
  state: SyncDocumentState
  reason: SyncDocumentReason
  lastError?: string
}

export type SyncLogLevel = 'info' | 'warn' | 'error'

export interface SyncLogEntry {
  at: number
  level: SyncLogLevel
  message: string
}
