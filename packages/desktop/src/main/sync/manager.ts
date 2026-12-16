import path from 'node:path'
import { createHash } from 'node:crypto'
import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import type Accessor from '../app/accessor'
import type {
  SyncDocumentStatus,
  SyncLogEntry,
  SyncStatus,
  SyncVaultContext,
  VaultSyncConfig
} from '@shared/types/sync'
import { resolveSidecarBinary } from './binary'
import { VaultSidecar } from './sidecar'
import { mergeVaultSyncConfig, readVaultSyncConfig, writeVaultSyncConfig } from './vaultConfig'
import { emptyDocumentState } from './sidecarConfig'
import {
  evaluateDocumentSyncStatus,
  readDocumentHash,
  resolveVaultRelativePath
} from './documentStatus'

const disabledStatus = (message = 'Sync is disabled'): SyncStatus => ({
  state: 'disabled',
  message
})

const vaultDataDir = (userDataPath: string, root: string): string => {
  const key = createHash('sha1').update(root).digest('hex').slice(0, 16)
  return path.join(userDataPath, 'data', key)
}

/**
 * Routes a shared sidecar per vault. Windows opened on the same folder share
 * one daemon; the daemon is stopped when the last window leaves the vault.
 */
export class SyncManager {
  private readonly _bindings = new Map<number, string>()
  private readonly _instances = new Map<string, VaultSidecar>()
  private readonly _pendingStops = new Map<string, Promise<void>>()
  private readonly _settingsContext = new Map<number, number>()

  constructor(private readonly _accessor: Accessor) {}

  registerIpc(): void {
    ipcMain.handle('mt::sync::context', (event) => this._contextFor(event.sender))
    ipcMain.handle(
      'mt::sync::update-config',
      (event, patch: Partial<VaultSyncConfig>, apiToken?: string) =>
        this._updateConfigFor(event.sender, patch, apiToken)
    )
    ipcMain.handle('mt::sync::document-status', (event, pathname: string, dirty: boolean) =>
      this._documentStatusFor(event.sender, pathname, dirty)
    )
    ipcMain.handle('mt::sync::logs', (event) => this._logsFor(event.sender))
    ipcMain.handle('mt::sync::clear-logs', (event) => this._clearLogsFor(event.sender))
  }

  bindWindow(windowId: number, root: string | null): void {
    const normalized = root ? path.resolve(root) : null
    const current = this._bindings.get(windowId)
    if (current === normalized) return
    if (current) {
      this._bindings.delete(windowId)
      this._releaseIfUnused(current)
    }
    if (normalized) {
      this._bindings.set(windowId, normalized)
      void this._ensureInstance(normalized, true)
    }
    this._notifySettingsContext(windowId)
  }

  unbindWindow(windowId: number): void {
    const root = this._bindings.get(windowId)
    if (!root) return
    this._bindings.delete(windowId)
    this._releaseIfUnused(root)
    this._notifySettingsContext(windowId)
  }

  setSettingsContext(settingsWindowId: number, editorWindowId: number | null): void {
    const changed =
      editorWindowId == null
        ? this._settingsContext.delete(settingsWindowId)
        : this._settingsContext.get(settingsWindowId) !== editorWindowId
    if (editorWindowId != null) this._settingsContext.set(settingsWindowId, editorWindowId)
    if (changed) this._sendContextChanged(settingsWindowId)
  }

  clearSettingsContext(settingsWindowId: number): void {
    this._settingsContext.delete(settingsWindowId)
  }

  shutdownAll(): void {
    for (const instance of this._instances.values()) instance.shutdown()
    this._instances.clear()
    this._pendingStops.clear()
    this._bindings.clear()
  }

  private async _ensureInstance(root: string, start: boolean): Promise<VaultSidecar> {
    const existing = this._instances.get(root)
    if (existing) return existing

    const instance = new VaultSidecar({
      vaultRoot: root,
      dataDir: vaultDataDir(this._accessor.paths.userDataPath, root),
      readConfig: () => {
        const { config } = readVaultSyncConfig(root)
        const apiToken = this._accessor.preferences.getItem<string>('syncApiToken') ?? ''
        return { config, apiToken: apiToken.trim() }
      },
      resolveBinary: () =>
        resolveSidecarBinary({
          isPackaged: app.isPackaged,
          appPath: app.getAppPath(),
          resourcesPath: process.resourcesPath
        }),
      onStatus: (status) => this._broadcastForRoot(root, 'mt::sync::status', status),
      onLog: (entry) => this._broadcastForRoot(root, 'mt::sync::log-entry', entry),
      onStateChange: () => this._broadcastForRoot(root, 'mt::sync::documents-changed', undefined)
    })
    this._instances.set(root, instance)

    const pending = this._pendingStops.get(root)
    if (!pending) {
      if (start) instance.start()
      return instance
    }
    await pending
    if (start) instance.start()
    return instance
  }

  private _releaseIfUnused(root: string): void {
    for (const boundRoot of this._bindings.values()) {
      if (boundRoot === root) return
    }
    const instance = this._instances.get(root)
    if (!instance) return
    this._instances.delete(root)
    const stopping: Promise<void> = instance
      .stop()
      .catch(() => undefined)
      .finally(() => {
        if (this._pendingStops.get(root) === stopping) this._pendingStops.delete(root)
      })
    this._pendingStops.set(root, stopping)
  }

  private _contextFor(sender: WebContents): SyncVaultContext {
    const root = this._rootFor(sender)
    if (!root) {
      return { vaultRoot: null, config: null, status: disabledStatus('No vault is open') }
    }
    const { config, error } = readVaultSyncConfig(root)
    const instance = this._instances.get(root)
    return {
      vaultRoot: root,
      config,
      status: instance?.getStatus() ?? disabledStatus(),
      ...(error ? { configError: error } : {})
    }
  }

  private async _updateConfigFor(
    sender: WebContents,
    patch: Partial<VaultSyncConfig>,
    apiToken?: string
  ): Promise<SyncVaultContext> {
    if (apiToken !== undefined) {
      this._accessor.preferences.setItem('syncApiToken', apiToken.trim())
    }
    const root = this._rootFor(sender)
    if (!root) return this._contextFor(sender)

    const current = readVaultSyncConfig(root).config
    writeVaultSyncConfig(root, mergeVaultSyncConfig(current, patch ?? {}))
    const instance = await this._ensureInstance(root, false)
    await instance.applyConfig()
    this._notifyRoot(root)
    return this._contextFor(sender)
  }

  private _documentStatusFor(
    sender: WebContents,
    pathname: string,
    dirty: boolean
  ): SyncDocumentStatus {
    const root = this._rootFor(sender)
    if (!root) return { state: 'unsynced', reason: 'outsideVault' }
    const instance = this._instances.get(root)
    if (instance) return instance.getDocumentStatus(pathname, dirty)
    const { config } = readVaultSyncConfig(root)
    const normalizedPath = typeof pathname === 'string' ? pathname : ''
    const relativePath = normalizedPath ? resolveVaultRelativePath(root, normalizedPath) : null
    const diskHash =
      relativePath && !dirty ? readDocumentHash(normalizedPath, relativePath) : null
    return evaluateDocumentSyncStatus({
      pathname: normalizedPath,
      relativePath,
      dirty,
      config,
      vaultStatus: disabledStatus(),
      state: emptyDocumentState(),
      diskHash
    })
  }

  private _logsFor(sender: WebContents): SyncLogEntry[] {
    const root = this._rootFor(sender)
    const instance = root ? this._instances.get(root) : undefined
    return instance ? instance.getLogs() : []
  }

  private _clearLogsFor(sender: WebContents): void {
    const root = this._rootFor(sender)
    const instance = root ? this._instances.get(root) : undefined
    instance?.clearLogs()
  }

  private _rootFor(sender: WebContents): string | null {
    const window = BrowserWindow.fromWebContents(sender)
    if (!window) return null
    const mappedEditorId = this._settingsContext.get(window.id)
    const editorId =
      mappedEditorId ??
      this._editorIdForWebContents(sender) ??
      this._accessor.windowManager.getActiveEditorId()
    return editorId == null ? null : (this._bindings.get(editorId) ?? null)
  }

  private _editorIdForWebContents(sender: WebContents): number | null {
    const editor = this._accessor.windowManager.getEditorForWebContents(sender)
    return editor?.id ?? null
  }

  private _targetsForRoot(root: string): Set<number> {
    const targets = new Set<number>()
    for (const [windowId, boundRoot] of this._bindings) {
      if (boundRoot === root) targets.add(windowId)
    }
    for (const [settingsId, editorId] of this._settingsContext) {
      if (targets.has(editorId)) targets.add(settingsId)
    }
    return targets
  }

  private _broadcastForRoot(root: string, channel: string, payload: unknown): void {
    for (const id of this._targetsForRoot(root)) {
      const window = BrowserWindow.fromId(id)
      if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
    }
  }

  private _notifyRoot(root: string): void {
    for (const id of this._targetsForRoot(root)) this._sendContextChanged(id)
  }

  private _notifySettingsContext(editorWindowId: number): void {
    for (const [settingsId, mappedEditorId] of this._settingsContext) {
      if (mappedEditorId === editorWindowId) this._sendContextChanged(settingsId)
    }
  }

  private _sendContextChanged(settingsWindowId: number): void {
    const window = BrowserWindow.fromId(settingsWindowId)
    if (window && !window.isDestroyed()) {
      window.webContents.send('mt::sync::context-changed')
    }
  }
}

let manager: SyncManager | null = null

export const initializeSyncManager = (accessor: Accessor): void => {
  if (manager) return
  manager = new SyncManager(accessor)
  manager.registerIpc()
}

export const getSyncManager = (): SyncManager | null => manager
