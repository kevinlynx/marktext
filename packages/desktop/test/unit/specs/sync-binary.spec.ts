import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveSidecarBinary, type SidecarBinaryLookup } from '../../../src/main/sync/binary'

const tempDirs: string[] = []

const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-sync-binary-'))
  tempDirs.push(dir)
  return dir
}

const executable = (filePath: string): string => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, '#!/bin/sh\n')
  fs.chmodSync(filePath, 0o755)
  return filePath
}

const lookup = (overrides: Partial<SidecarBinaryLookup> = {}): SidecarBinaryLookup => ({
  isPackaged: false,
  appPath: tempDir(),
  resourcesPath: tempDir(),
  platform: 'darwin',
  arch: 'arm64',
  env: {},
  ...overrides
})

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('sidecar binary resolution', () => {
  it('prefers the explicit environment override', () => {
    const binary = executable(path.join(tempDir(), 'custom-sync'))
    expect(resolveSidecarBinary(lookup({ env: { MARKTEXT_SYNC_BINARY: binary } }))).toEqual({
      path: binary
    })
  })

  it('rejects an override that is not executable', () => {
    const binary = path.join(tempDir(), 'not-executable')
    fs.writeFileSync(binary, '')
    const result = resolveSidecarBinary(lookup({ env: { MARKTEXT_SYNC_BINARY: binary } }))
    expect(result.error).toContain('MARKTEXT_SYNC_BINARY is not an executable file')
  })

  it('resolves the packaged resource path', () => {
    const resourcesPath = tempDir()
    const binary = executable(path.join(resourcesPath, 'sync', 'go-fast-note-sync'))
    expect(resolveSidecarBinary(lookup({ isPackaged: true, resourcesPath }))).toEqual({
      path: binary
    })
  })

  it('resolves the development staging path written by fetch:sync', () => {
    const appPath = tempDir()
    const binary = executable(path.join(appPath, 'resources', 'sync-current', 'go-fast-note-sync'))
    expect(resolveSidecarBinary(lookup({ appPath }))).toEqual({ path: binary })
  })

  it('prefers a manually placed development binary over the staging path', () => {
    const appPath = tempDir()
    executable(path.join(appPath, 'resources', 'sync-current', 'go-fast-note-sync'))
    const manual = executable(path.join(appPath, 'resources', 'sync', 'go-fast-note-sync'))
    expect(resolveSidecarBinary(lookup({ appPath }))).toEqual({ path: manual })
  })

  it('reports Windows arm64 as unsupported before probing the filesystem', () => {
    expect(resolveSidecarBinary(lookup({ platform: 'win32', arch: 'arm64' }))).toEqual({
      error: 'Cloud sync is not available for Windows on arm64.'
    })
  })

  it('explains how to recover when the binary is missing', () => {
    const result = resolveSidecarBinary(lookup())
    expect(result.error).toContain('Sync engine binary not found')
    expect(result.error).toContain('MARKTEXT_SYNC_BINARY')
  })
})
