import { describe, expect, it } from 'vitest'
import type { SyncStatus, VaultSyncConfig } from '../../../src/shared/types/sync'
import { emptyDocumentState } from '../../../src/main/sync/sidecarConfig'
import {
  evaluateDocumentSyncStatus,
  hashFileBytes,
  hashNoteText,
  isExcludedFromSync,
  resolveVaultRelativePath
} from '../../../src/main/sync/documentStatus'

const config: VaultSyncConfig = {
  enabled: true,
  serverUrl: 'https://sync.example.com',
  clientType: 'MarkText',
  vault: 'notes',
  excludeFolders: ['drafts', 'private/cache'],
  excludeExtensions: ['tmp']
}

const vaultStatus = (state: SyncStatus['state'], extra: Partial<SyncStatus> = {}): SyncStatus => ({
  state,
  message: state,
  ...extra
})

const baseInput = {
  pathname: '/vault/notes/demo.md',
  relativePath: 'notes/demo.md',
  dirty: false,
  config,
  vaultStatus: vaultStatus('connected'),
  state: emptyDocumentState(),
  diskHash: '100'
}

describe('document sync hashing', () => {
  it('matches the daemon hash implementation', () => {
    expect(hashNoteText('')).toBe('0')
    expect(hashNoteText('hello')).toBe('99162322')
    expect(hashFileBytes(Buffer.from('hello'))).toBe('99162322')
    expect(hashNoteText('a😀')).toBe('1866116')
  })
})

describe('document sync status', () => {
  it('resolves vault-relative paths and rejects files outside the vault', () => {
    expect(resolveVaultRelativePath('/vault', '/vault/notes/demo.md')).toBe('notes/demo.md')
    expect(resolveVaultRelativePath('/vault', '/other/demo.md')).toBeNull()
    expect(resolveVaultRelativePath('/vault', '/vault')).toBeNull()
  })

  it('matches upstream exclusion rules', () => {
    expect(isExcludedFromSync('notes/demo.md', config)).toBe(false)
    expect(isExcludedFromSync('.marktext/vault.json', config)).toBe(true)
    expect(isExcludedFromSync('notes/.hidden/demo.md', config)).toBe(true)
    expect(isExcludedFromSync('drafts/demo.md', config)).toBe(true)
    expect(isExcludedFromSync('a/drafts/demo.md', config)).toBe(true)
    expect(isExcludedFromSync('private/cache/demo.md', config)).toBe(true)
    expect(isExcludedFromSync('notes/demo.tmp', config)).toBe(true)
  })

  it('reports untitled, outside-vault, excluded, dirty and missing files', () => {
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, pathname: '', relativePath: null })
    ).toEqual({ state: 'unsynced', reason: 'untitled' })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, relativePath: null })
    ).toEqual({ state: 'unsynced', reason: 'outsideVault' })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, relativePath: 'drafts/demo.md' })
    ).toEqual({ state: 'unsynced', reason: 'excluded' })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, dirty: true, diskHash: null })
    ).toEqual({ state: 'unsynced', reason: 'dirty' })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, diskHash: null })
    ).toEqual({ state: 'unsynced', reason: 'notSynced' })
  })

  it('reports synced when the state file records the current content hash', () => {
    const state = emptyDocumentState()
    state.fileHashMap.set('notes/demo.md', '100')
    expect(evaluateDocumentSyncStatus({ ...baseInput, state })).toEqual({
      state: 'synced',
      reason: 'synced'
    })
  })

  it('reports syncing for pending modifications and active sync rounds', () => {
    const pendingState = emptyDocumentState()
    pendingState.pendingNotes.add('notes/demo.md')
    expect(evaluateDocumentSyncStatus({ ...baseInput, state: pendingState, diskHash: '101' })).toEqual({
      state: 'syncing',
      reason: 'pending'
    })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, vaultStatus: vaultStatus('syncing') })
    ).toEqual({ state: 'syncing', reason: 'pending' })
  })

  it('reports unsynced when local content differs while no sync is in flight', () => {
    expect(evaluateDocumentSyncStatus(baseInput)).toEqual({
      state: 'unsynced',
      reason: 'notSynced'
    })
    expect(
      evaluateDocumentSyncStatus({ ...baseInput, vaultStatus: vaultStatus('disconnected') })
    ).toEqual({ state: 'unsynced', reason: 'notSynced' })
  })

  it('reports errors from path logs and vault failures when content is unsynced', () => {
    expect(
      evaluateDocumentSyncStatus({
        ...baseInput,
        pathError: '[handler] NoteSyncNeedPush send "notes/demo.md": permission denied'
      })
    ).toEqual({
      state: 'error',
      reason: 'syncError',
      lastError: '[handler] NoteSyncNeedPush send "notes/demo.md": permission denied'
    })
    expect(
      evaluateDocumentSyncStatus({
        ...baseInput,
        vaultStatus: vaultStatus('error', { lastError: 'Auth failed' })
      })
    ).toEqual({ state: 'error', reason: 'connectionError', lastError: 'Auth failed' })
  })

  it('keeps a synced document synced even if an older path error or connection error exists', () => {
    const state = emptyDocumentState()
    state.fileHashMap.set('notes/demo.md', '100')
    expect(
      evaluateDocumentSyncStatus({
        ...baseInput,
        state,
        pathError: 'old error',
        vaultStatus: vaultStatus('error', { lastError: 'Auth failed' })
      })
    ).toEqual({ state: 'synced', reason: 'synced' })
  })
})
