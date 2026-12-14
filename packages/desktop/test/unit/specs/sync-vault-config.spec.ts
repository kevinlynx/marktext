import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  convertExcludePatterns,
  defaultVaultSyncConfig,
  mergeVaultSyncConfig,
  readVaultSyncConfig,
  vaultConfigPath,
  writeVaultSyncConfig
} from '../../../src/main/sync/vaultConfig'

const tempRoots: string[] = []

const makeVault = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-vault-config-'))
  tempRoots.push(root)
  return root
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('vault sync config', () => {
  it('uses disabled, vault-local defaults when no file exists', () => {
    const root = makeVault()
    const { config, error } = readVaultSyncConfig(root)
    expect(error).toBeUndefined()
    expect(config).toEqual(defaultVaultSyncConfig(root))
    expect(config.enabled).toBe(false)
    expect(config.vault).toBe(path.basename(root))
    expect(config.excludeFolders).toContain('.marktext')
    expect(config.excludeExtensions).toEqual([])
  })

  it('reads the sync section and reports damaged files without enabling sync', () => {
    const root = makeVault()
    const filePath = vaultConfigPath(root)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })

    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        sync: {
          enabled: true,
          serverUrl: 'https://sync.example.com',
          vault: 'notes',
          excludeFolders: ['private', 'cache'],
          excludeExtensions: ['tmp'],
          conflictStrategy: 'ignoreTimeMerge'
        }
      })
    )
    const { config } = readVaultSyncConfig(root)
    expect(config).toMatchObject({
      enabled: true,
      serverUrl: 'https://sync.example.com',
      vault: 'notes',
      excludeFolders: ['private', 'cache'],
      excludeExtensions: ['tmp']
    })
    expect('conflictStrategy' in config).toBe(false)

    fs.writeFileSync(filePath, '{')
    const damaged = readVaultSyncConfig(root)
    expect(damaged.error).toBeTruthy()
    expect(damaged.config.enabled).toBe(false)
  })

  it('migrates legacy glob exclusions to folders and extensions', () => {
    const root = makeVault()
    const filePath = vaultConfigPath(root)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        sync: {
          enabled: true,
          excludePatterns: ['drafts/**', 'private/cache/', '*.tmp', '**/build/**', 'a*b']
        }
      })
    )
    const { config } = readVaultSyncConfig(root)
    expect(config.excludeFolders).toEqual(['drafts', 'private/cache', 'build'])
    expect(config.excludeExtensions).toEqual(['tmp'])
  })

  it('converts only patterns the sidecar can express', () => {
    expect(convertExcludePatterns(['./node_modules/**', '**/vendor/', '*.PDF'])).toEqual({
      excludeFolders: ['node_modules', 'vendor'],
      excludeExtensions: ['PDF']
    })
  })

  it('writes only the sync section and keeps unrelated vault settings', () => {
    const root = makeVault()
    const filePath = vaultConfigPath(root)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        editor: { fontSize: 18 },
        sync: {
          futureKey: 1,
          excludePatterns: ['drafts/**'],
          conflictStrategy: 'ignoreTimeMerge'
        }
      })
    )

    const config = mergeVaultSyncConfig(readVaultSyncConfig(root).config, {
      enabled: true,
      serverUrl: 'https://sync.example.com',
      clientType: ' MarkText ',
      excludeFolders: [],
      excludeExtensions: ['tmp']
    })
    writeVaultSyncConfig(root, config)

    const written = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    expect(written.editor).toEqual({ fontSize: 18 })
    expect(written.sync.futureKey).toBe(1)
    expect(written.sync.enabled).toBe(true)
    expect(written.sync.clientType).toBe('MarkText')
    expect(written.sync.excludeFolders).toEqual([])
    expect(written.sync.excludeExtensions).toEqual(['tmp'])
    expect(written.sync.excludePatterns).toBeUndefined()
    expect(written.sync.conflictStrategy).toBeUndefined()
  })

  it('coerces malformed patches instead of persisting them', () => {
    const current = defaultVaultSyncConfig('/tmp/vault')
    const merged = mergeVaultSyncConfig(current, {
      enabled: 'yes' as unknown as boolean,
      serverUrl: 42 as unknown as string,
      excludeFolders: 'drafts' as unknown as string[],
      excludeExtensions: null as unknown as string[],
      vault: ''
    })
    expect(merged.enabled).toBe(current.enabled)
    expect(merged.serverUrl).toBe(current.serverUrl)
    expect(merged.excludeFolders).toEqual(current.excludeFolders)
    expect(merged.excludeExtensions).toEqual(current.excludeExtensions)
    expect(merged.vault).toBe(current.vault)
  })
})
