import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildSidecarConfigYaml,
  classifySidecarLogLine,
  readSidecarDocumentState,
  readSidecarState,
  validateSidecarConfig
} from '../../../src/main/sync/sidecarConfig'

const tempPaths: string[] = []

const tempFile = (name: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-sidecar-'))
  tempPaths.push(dir)
  return path.join(dir, name)
}

afterEach(() => {
  for (const dir of tempPaths.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const baseInput = {
  config: {
    enabled: true,
    serverUrl: 'https://sync.example.com',
    clientType: 'MarkText',
    vault: 'notes',
    excludeFolders: ['.git', 'node_modules'],
    excludeExtensions: ['tmp']
  },
  apiToken: "tok'en",
  vaultRoot: '/tmp/vault',
  stateFile: '/tmp/state.json'
}

describe('sidecar config', () => {
  it('validates endpoint, token and vault name', () => {
    expect(validateSidecarConfig(baseInput)).toBeNull()
    expect(
      validateSidecarConfig({ ...baseInput, config: { ...baseInput.config, serverUrl: 'ftp://x' } })
    ).toMatch(/http/)
    expect(validateSidecarConfig({ ...baseInput, apiToken: '  ' })).toMatch(/token/i)
    expect(
      validateSidecarConfig({ ...baseInput, config: { ...baseInput.config, vault: ' ' } })
    ).toMatch(/vault/i)
  })

  it('writes the fields the daemon expects and quotes scalars', () => {
    const yaml = buildSidecarConfigYaml(baseInput)
    expect(yaml).toContain("api: 'https://sync.example.com'")
    expect(yaml).toContain("api_token: 'tok''en'")
    expect(yaml).toContain("vault_path: '/tmp/vault'")
    expect(yaml).toContain("client_type: 'MarkText'")
    expect(yaml).toContain('sync_enabled: true')
    expect(yaml).toContain('config_sync_enabled: false')
    expect(yaml).toContain('readonly_sync_enabled: false')
    expect(yaml).toContain("offline_sync_strategy: ''")
    expect(yaml).toContain("sync_exclude_folders:\n  - '.git'\n  - 'node_modules'")
    expect(yaml).toContain("sync_exclude_extensions:\n  - 'tmp'")
    expect(yaml).toContain("state_file: '/tmp/state.json'")
  })

  it('writes empty lists inline', () => {
    const yaml = buildSidecarConfigYaml({
      ...baseInput,
      config: { ...baseInput.config, excludeFolders: [], excludeExtensions: [] }
    })
    expect(yaml).toContain('sync_exclude_folders: []')
    expect(yaml).toContain('sync_exclude_extensions: []')
  })
})

describe('sidecar state', () => {
  it('normalizes sync times and counts pending work', () => {
    const statePath = tempFile('state.json')
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        note_sync_time: 1_700_000_000,
        file_sync_time: 1_700_000_100,
        pending_note_modifies: { a: 'h', b: 'h' },
        pending_upload_hashes: { c: 'h' },
        upload_checkpoints: { d: {} }
      })
    )
    const summary = readSidecarState(statePath)
    expect(summary.lastSyncedAt).toBe(1_700_000_100_000)
    expect(summary.pending).toBe(4)
    expect(summary.revision).not.toBe('')
  })

  it('keeps millisecond timestamps unchanged and ignores damaged files', () => {
    const statePath = tempFile('state.json')
    fs.writeFileSync(statePath, JSON.stringify({ note_sync_time: 1_700_000_000_000 }))
    expect(readSidecarState(statePath).lastSyncedAt).toBe(1_700_000_000_000)

    fs.writeFileSync(statePath, '{')
    expect(readSidecarState(statePath)).toEqual({ pending: 0, revision: '' })
  })

  it('extracts per-document hashes and pending work', () => {
    const statePath = tempFile('state.json')
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        file_hash_map: {
          'note.md': { hash: '123', mtime: 1, size: 3 },
          'skip.md': { hash: '', mtime: 1, size: 0 }
        },
        pending_note_modifies: { 'note.md': '456' },
        pending_upload_hashes: { 'image.png': '789' }
      })
    )
    const state = readSidecarDocumentState(statePath)
    expect([...state.fileHashMap.entries()]).toEqual([['note.md', '123']])
    expect([...state.pendingNotes]).toEqual(['note.md'])
    expect([...state.pendingFiles]).toEqual(['image.png'])
  })

  it('changes the revision when the synced file map changes', () => {
    const statePath = tempFile('state.json')
    fs.writeFileSync(statePath, JSON.stringify({ file_hash_map: { 'a.md': { hash: '1' } } }))
    const first = readSidecarState(statePath).revision
    fs.writeFileSync(statePath, JSON.stringify({ file_hash_map: { 'a.md': { hash: '2' } } }))
    const second = readSidecarState(statePath).revision
    expect(first).not.toBe(second)
  })
})

describe('sidecar log parsing', () => {
  it('strips the daemon timestamp and detects connection events', () => {
    const connected = classifySidecarLogLine('2026/12/13 10:00:00 [ws] connected (wsCount=3)')
    expect(connected).toEqual({
      message: '[ws] connected (wsCount=3)',
      level: 'info',
      event: 'ws-connected'
    })
    expect(classifySidecarLogLine('[auth] authorization successful (code=0)')?.event).toBe(
      'auth-ok'
    )
    expect(classifySidecarLogLine('[auth] authorization failed code=315')?.level).toBe('error')
    expect(classifySidecarLogLine('[ws] reconnecting in 2s (attempt 4/15)')?.event).toBe(
      'ws-reconnecting'
    )
    expect(
      classifySidecarLogLine('[ws] max reconnect attempts (15) reached, giving up')?.event
    ).toBe('ws-gave-up')
    const failedPing = classifySidecarLogLine('[ws] ping write: broken pipe')
    expect(failedPing?.event).toBe('ws-reconnecting')
    expect(failedPing?.level).toBe('warn')
  })

  it('ignores skipped sync rounds and recognizes completed rounds', () => {
    expect(classifySidecarLogLine('[sync] handleSync: already syncing, skipping')?.event).toBe(
      undefined
    )
    expect(classifySidecarLogLine('[sync] send NoteSync: {}')?.event).toBe('sync-start')
    expect(classifySidecarLogLine('[sync] sync round complete (wasInitSync=false)')?.event).toBe(
      'sync-complete'
    )
    expect(classifySidecarLogLine('   ')).toBeNull()
  })
})
