import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSION = '1.1.4'
const RELEASE_URL = `https://github.com/erichll/go-fast-note-sync/releases/download/v${VERSION}`
const ASSET_NAME = 'go-fast-note-sync'
const STAGED_BINARY_NAME = 'go-fast-fuzzy'
const BINARY_CACHE = fileURLToPath(new URL('../resources/sync', import.meta.url))
const STAGING_DIR = path.join(path.dirname(BINARY_CACHE), 'sync-current')

// Official checksums.txt for v1.1.4. Keep in sync with the release when bumping.
const TARGETS = {
  'darwin-x64': {
    asset: 'go-fast-note-sync_darwin_amd64.tar.gz',
    sha256: 'e01043a2999d71c81119aef596245a9e6647a0afa0f3043f4651ce7dff7efeb3'
  },
  'darwin-arm64': {
    asset: 'go-fast-note-sync_darwin_arm64.tar.gz',
    sha256: '6a8e3665d5d792185f060850b125eb5d3f96ab1c2c459abaf9cabdac698aae60'
  },
  'linux-x64': {
    asset: 'go-fast-note-sync_linux_amd64.tar.gz',
    sha256: '302dec15ed91a131f43ede8f30f85a342fc7d4a191691c008f9fc50d7b7e3053'
  },
  'linux-arm64': {
    asset: 'go-fast-note-sync_linux_arm64.tar.gz',
    sha256: '8c64ade0e861af75d01093cb6bda591d201b540f5816c8a8c4ab38294bc97a3a'
  },
  'win32-x64': {
    asset: 'go-fast-note-sync_windows_amd64.zip',
    sha256: '835c56f2bbe9cdf6a170f5c2a8b8e6766e5fab2465d6898d378dc8d2c7e8ebc1'
  }
}

const HOST_TARGET = `${process.platform}-${process.arch}`

const fail = (message) => {
  console.error(`[fetch-sync-binary] ${message}`)
  process.exit(1)
}

const sha256 = (filePath) =>
  createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')

const parseTargets = () => {
  const args = process.argv.slice(2)
  if (args.includes('--all')) return { targets: Object.keys(TARGETS), stage: null }

  const explicit = []
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--target') {
      const value = args[index + 1]
      if (!value) fail('--target requires a value, for example darwin-arm64')
      explicit.push(value)
      index++
    }
  }
  if (explicit.length > 0) return { targets: explicit, stage: explicit[explicit.length - 1] }
  return { targets: [HOST_TARGET], stage: HOST_TARGET }
}

const downloadViaFetch = async (url, destination) => {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()))
}

// Node's fetch ignores the system proxy configuration and can time out on
// networks where curl succeeds, so fall back to the platform curl binary.
const downloadViaCurl = (url, destination) => {
  execFileSync(
    'curl',
    [
      '--fail',
      '--location',
      '--silent',
      '--show-error',
      '--retry',
      '2',
      '--connect-timeout',
      '20',
      '--max-time',
      '120',
      '-o',
      destination,
      url
    ],
    { stdio: 'inherit' }
  )
}

const download = async (target, destination) => {
  const url = `${RELEASE_URL}/${target.asset}`
  const attempts = 3
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      try {
        await downloadViaFetch(url, destination)
      } catch (fetchError) {
        console.warn(`[fetch-sync-binary] fetch failed (${fetchError.message}), trying curl`)
        downloadViaCurl(url, destination)
      }
      const actual = sha256(destination)
      if (actual !== target.sha256) {
        throw new Error(`checksum mismatch: expected ${target.sha256}, got ${actual}`)
      }
      return
    } catch (error) {
      fs.rmSync(destination, { force: true })
      if (attempt === attempts) {
        throw new Error(`cannot download ${target.asset}: ${error.message}`, { cause: error })
      }
      console.warn(`[fetch-sync-binary] ${target.asset} attempt ${attempt} failed, retrying`)
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
    }
  }
}

const extract = (archivePath, targetDir) => {
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-sync-'))
  try {
    execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' })
    // The release archive always contains the binary under its bare name.
    const names = fs.readdirSync(extractDir)
    const binarySource = names.find((name) => name === ASSET_NAME || name === `${ASSET_NAME}.exe`)
    if (!binarySource) throw new Error(`archive does not contain ${ASSET_NAME}`)
    const binaryDestination = path.join(targetDir, path.basename(binarySource))
    fs.copyFileSync(path.join(extractDir, binarySource), binaryDestination)
    if (!binarySource.endsWith('.exe')) fs.chmodSync(binaryDestination, 0o755)

    const license = names.find((name) => /^licen[cs]e$/i.test(name))
    if (license) fs.copyFileSync(path.join(extractDir, license), path.join(targetDir, 'LICENSE'))
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true })
  }
}

const ensureTarget = async (targetId) => {
  const target = TARGETS[targetId]
  if (!target) {
    if (targetId === 'win32-arm64') return { unsupported: 'win32-arm64' }
    fail(`unknown target ${targetId}; supported: ${Object.keys(TARGETS).join(', ')}`)
  }

  const targetDir = path.join(BINARY_CACHE, targetId)
  const binaryName = targetId.startsWith('win32') ? `${ASSET_NAME}.exe` : ASSET_NAME
  const binaryPath = path.join(targetDir, binaryName)
  const markerPath = path.join(targetDir, '.archive-sha256')

  const cached =
    fs.existsSync(binaryPath) &&
    fs.existsSync(markerPath) &&
    fs.readFileSync(markerPath, 'utf8').trim() === target.sha256
  if (cached) {
    console.log(`[fetch-sync-binary] ${targetId} is cached`)
    return { targetId }
  }

  fs.rmSync(targetDir, { recursive: true, force: true })
  fs.mkdirSync(targetDir, { recursive: true })

  const archivePath = path.join(targetDir, target.asset)
  console.log(`[fetch-sync-binary] downloading ${target.asset}`)
  try {
    await download(target, archivePath)
    extract(archivePath, targetDir)
  } finally {
    fs.rmSync(archivePath, { force: true })
  }
  fs.writeFileSync(markerPath, `${target.sha256}\n`)
  return { targetId }
}

const stage = (targetId) => {
  fs.rmSync(STAGING_DIR, { recursive: true, force: true })
  if (targetId === 'win32-arm64') {
    fs.mkdirSync(STAGING_DIR, { recursive: true })
    fs.writeFileSync(
      path.join(STAGING_DIR, 'UNSUPPORTED.txt'),
      'Cloud sync is not available for Windows on arm64: the upstream sync engine has no arm64 build.\n'
    )
    return
  }

  const targetDir = path.join(BINARY_CACHE, targetId)
  fs.cpSync(targetDir, STAGING_DIR, {
    recursive: true,
    filter: (source) => !path.basename(source).startsWith('.')
  })
  const extension = targetId.startsWith('win32') ? '.exe' : ''
  fs.renameSync(
    path.join(STAGING_DIR, `${ASSET_NAME}${extension}`),
    path.join(STAGING_DIR, `${STAGED_BINARY_NAME}${extension}`)
  )
}

const { targets, stage: stageTarget } = parseTargets()
for (const targetId of targets) await ensureTarget(targetId)
if (stageTarget) stage(stageTarget)
console.log(
  `[fetch-sync-binary] ready for ${stageTarget ?? 'no staging target'} (v${VERSION})`
)
