import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import writeFileAtomic from 'write-file-atomic'
import type {
  SyncDocumentStatus,
  SyncLogEntry,
  SyncStatus,
  VaultSyncConfig
} from '@shared/types/sync'
import type { SidecarBinaryResolution } from './binary'
import {
  buildSidecarConfigYaml,
  classifySidecarLogLine,
  readSidecarDocumentState,
  readSidecarState,
  validateSidecarConfig,
  type SidecarLogEvent
} from './sidecarConfig'
import {
  evaluateDocumentSyncStatus,
  readDocumentHash,
  resolveVaultRelativePath
} from './documentStatus'

export interface SidecarConfigSnapshot {
  config: VaultSyncConfig
  apiToken: string
}

export interface VaultSidecarOptions {
  vaultRoot: string
  dataDir: string
  readConfig: () => SidecarConfigSnapshot
  resolveBinary: () => SidecarBinaryResolution
  onStatus: (status: SyncStatus) => void
  onLog: (entry: SyncLogEntry) => void
  onStateChange?: () => void
}

type SidecarPhase =
  | 'disabled'
  | 'starting'
  | 'authenticating'
  | 'connected'
  | 'syncing'
  | 'disconnected'
  | 'connecting'
  | 'error'

const MAX_LOGS = 500
const LOG_FILE_LIMIT = 5 * 1024 * 1024
const LOG_TAIL_BYTES = 256 * 1024
const CRASH_WINDOW_MS = 30_000
const MAX_RESTART_ATTEMPTS = 5
const HEARTBEAT_INTERVAL_MS = 5_000

const PHASE_MESSAGES: Record<SidecarPhase, string> = {
  disabled: 'Sync is disabled',
  starting: 'Starting sync engine',
  authenticating: 'Authenticating',
  connected: 'Connected',
  syncing: 'Synchronizing',
  disconnected: 'Connection lost',
  connecting: 'Connecting to server',
  error: 'Sync error'
}

const phaseState = (phase: SidecarPhase): SyncStatus['state'] => {
  switch (phase) {
    case 'disabled':
      return 'disabled'
    case 'connected':
      return 'connected'
    case 'syncing':
      return 'syncing'
    case 'disconnected':
      return 'disconnected'
    case 'error':
      return 'error'
    default:
      return 'connecting'
  }
}

const readLogTail = (filePath: string): SyncLogEntry[] => {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size === 0) return []
    const start = Math.max(0, stat.size - LOG_TAIL_BYTES)
    const fd = fs.openSync(filePath, 'r')
    try {
      const buffer = Buffer.alloc(stat.size - start)
      fs.readSync(fd, buffer, 0, buffer.length, start)
      const text = buffer.toString('utf8')
      const lines = text.split('\n').slice(start > 0 ? 1 : 0)
      const entries: SyncLogEntry[] = []
      for (const line of lines) {
        const match = /^(\S+) \[(info|warn|error)\] (.*)$/.exec(line)
        if (!match) continue
        const at = Date.parse(match[1])
        entries.push({
          at: Number.isNaN(at) ? Date.now() : at,
          level: match[2] as SyncLogEntry['level'],
          message: match[3]
        })
      }
      return entries.slice(-MAX_LOGS)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}

/**
 * Supervises one go-fast-note-sync process for a vault. MarkText writes the
 * YAML config and derives status from the daemon's state file and stdout; it
 * never talks to the sync server directly.
 */
export class VaultSidecar {
  private readonly _configPath: string
  private readonly _statePath: string
  private readonly _logPath: string
  private readonly _logs: SyncLogEntry[]
  private _status: SyncStatus = {
    state: 'disabled',
    message: PHASE_MESSAGES.disabled
  }
  private _emittedStatus = ''
  private _phase: SidecarPhase = 'disabled'
  private _child: ChildProcess | null = null
  private _desired = false
  private _restartAttempt = 0
  private _startedAt = 0
  private _restartTimer: ReturnType<typeof setTimeout> | null = null
  private _pollTimer: ReturnType<typeof setInterval> | null = null
  private _heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private _lastError: string | undefined
  private _lastSyncedAt: number | undefined
  private _pending = 0
  private _stateRevision = ''
  private _stdoutBuffer = ''
  private _stderrBuffer = ''
  private _logAppends = 0
  private _operation: Promise<void> = Promise.resolve()

  constructor(private readonly _options: VaultSidecarOptions) {
    this._configPath = path.join(_options.dataDir, 'config.yaml')
    this._statePath = path.join(_options.dataDir, 'state.json')
    this._logPath = path.join(_options.dataDir, 'sync-activity.log')
    fs.mkdirSync(_options.dataDir, { recursive: true })
    this._rotateLogIfNeeded()
    this._logs = readLogTail(this._logPath)
  }

  start(): void {
    this._desired = true
    void this._enqueue(() => this._applyConfig())
  }

  async applyConfig(): Promise<SyncStatus> {
    await this._enqueue(() => this._applyConfig())
    return this.getStatus()
  }

  async stop(): Promise<void> {
    this._desired = false
    this._clearRestartTimer()
    await this._enqueue(async() => {
      await this._stopProcess()
      this._removeConfigFile()
      this._setPhase('disabled')
    })
  }

  /** Synchronous best-effort shutdown for app quit; the daemon handles SIGTERM. */
  shutdown(): void {
    this._desired = false
    this._clearRestartTimer()
    this._stopPolling()
    this._stopHeartbeat()
    const child = this._child
    this._child = null
    if (child && child.exitCode === null) {
      try {
        child.kill('SIGTERM')
      } catch {
        /* the process is already gone */
      }
    }
    this._removeConfigFile()
  }

  getStatus(): SyncStatus {
    return { ...this._status }
  }

  getLogs(): SyncLogEntry[] {
    return this._logs.slice()
  }

  getDocumentStatus(pathname: string, dirty: boolean): SyncDocumentStatus {
    const snapshot = this._options.readConfig()
    const relativePath = pathname
      ? resolveVaultRelativePath(this._options.vaultRoot, pathname)
      : null
    const diskHash = relativePath && !dirty ? readDocumentHash(pathname, relativePath) : null
    return evaluateDocumentSyncStatus({
      pathname,
      relativePath,
      dirty,
      config: snapshot.config,
      vaultStatus: this._status,
      state: readSidecarDocumentState(this._statePath),
      diskHash,
      pathError: relativePath ? this._pathErrorFor(relativePath) : undefined
    })
  }

  private _pathErrorFor(relativePath: string): string | undefined {
    const quoted = [`"${relativePath}"`, `'${relativePath}'`]
    for (let i = this._logs.length - 1; i >= 0; i -= 1) {
      const entry = this._logs[i]
      const mentionsPath = quoted.some((value) => entry.message.includes(value))
      if (!mentionsPath) continue
      if (/skip excluded|skip large|preserve diverged|still exists|skip local delete/.test(entry.message)) {
        continue
      }
      const looksLikeFailure =
        entry.level === 'error' ||
        /:\s+\S/.test(entry.message) ||
        /\b(?:error|failed)\b/i.test(entry.message)
      if (looksLikeFailure) return entry.message
    }
    return undefined
  }

  clearLogs(): void {
    this._logs.length = 0
    try {
      fs.writeFileSync(this._logPath, '')
    } catch {
      /* logs are best-effort */
    }
  }

  private _enqueue(task: () => Promise<void>): Promise<void> {
    const run = this._operation.then(task, task)
    this._operation = run.catch(() => undefined)
    return run
  }

  private async _applyConfig(): Promise<void> {
    const snapshot = this._options.readConfig()
    if (!snapshot.config.enabled) {
      await this._stopProcess()
      this._removeConfigFile()
      this._lastError = undefined
      this._setPhase('disabled')
      return
    }

    const validation = validateSidecarConfig({
      config: snapshot.config,
      apiToken: snapshot.apiToken,
      vaultRoot: this._options.vaultRoot,
      stateFile: this._statePath
    })
    if (validation) {
      await this._stopProcess()
      this._removeConfigFile()
      this._desired = false
      this._setPhase('error', validation)
      return
    }

    const binary = this._options.resolveBinary()
    if (!binary.path) {
      await this._stopProcess()
      this._removeConfigFile()
      this._desired = false
      this._setPhase('error', binary.error)
      return
    }

    this._writeConfigFile(snapshot)
    await this._stopProcess()
    this._desired = true
    this._restartAttempt = 0
    this._lastError = undefined
    this._spawn(binary.path)
  }

  private _writeConfigFile(snapshot: SidecarConfigSnapshot): void {
    const yaml = buildSidecarConfigYaml({
      config: snapshot.config,
      apiToken: snapshot.apiToken,
      vaultRoot: this._options.vaultRoot,
      stateFile: this._statePath
    })
    writeFileAtomic.sync(this._configPath, yaml, { encoding: 'utf8', mode: 0o600 })
  }

  private _removeConfigFile(): void {
    try {
      fs.rmSync(this._configPath, { force: true })
    } catch {
      /* best-effort cleanup of the token-bearing file */
    }
  }

  private _spawn(binaryPath: string): void {
    let child: ChildProcess
    try {
      child = spawn(binaryPath, ['start', '--config', this._configPath], {
        cwd: this._options.vaultRoot,
        env: process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      this._setPhase('error', `Failed to start sync engine: ${String(error)}`)
      this._desired = false
      return
    }

    this._child = child
    this._startedAt = Date.now()
    this._stdoutBuffer = ''
    this._stderrBuffer = ''
    this._lastError = undefined
    this._setPhase('starting')

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => this._consume(chunk, 'stdout'))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => this._consume(chunk, 'stderr'))

    child.once('error', (error) => {
      if (this._child !== child) return
      this._child = null
      this._stopPolling()
      this._stopHeartbeat()
      this._setPhase('error', `Failed to start sync engine: ${error.message}`)
    })
    child.once('exit', (code, signal) => this._handleExit(child, code, signal))

    this._startHeartbeat(child)
    this._startPolling()
  }

  private _handleExit(
    child: ChildProcess,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    if (this._child !== child) return
    this._child = null
    this._flushBuffers()
    this._stopPolling()
    this._stopHeartbeat()
    if (!this._desired) return

    if (Date.now() - this._startedAt >= CRASH_WINDOW_MS) this._restartAttempt = 0
    this._restartAttempt += 1

    const detail =
      code !== null
        ? `Sync engine exited with code ${code}.`
        : `Sync engine was terminated${signal ? ` (${signal})` : ''}.`
    if (this._restartAttempt > MAX_RESTART_ATTEMPTS) {
      this._desired = false
      this._setPhase('error', `${detail} Too many consecutive exits.`)
      return
    }

    this._setPhase('connecting', `${detail} Restarting...`)
    const delay = Math.min(1000 * 2 ** (this._restartAttempt - 1), 30_000)
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null
      if (!this._desired) return
      const binary = this._options.resolveBinary()
      if (!binary.path) {
        this._desired = false
        this._setPhase('error', binary.error)
        return
      }
      this._spawn(binary.path)
    }, delay)
    this._restartTimer.unref?.()
  }

  private async _stopProcess(): Promise<void> {
    this._clearRestartTimer()
    this._stopPolling()
    this._stopHeartbeat()
    this._pending = 0
    const child = this._child
    this._child = null
    this._stdoutBuffer = ''
    this._stderrBuffer = ''
    if (!child || child.exitCode !== null) return

    await new Promise<void>((resolve) => {
      let settled = false
      let killTimer: ReturnType<typeof setTimeout> | null = null
      const finish = (): void => {
        if (settled) return
        settled = true
        if (killTimer) clearTimeout(killTimer)
        resolve()
      }
      child.once('exit', finish)
      child.once('error', finish)
      try {
        child.kill('SIGTERM')
      } catch {
        finish()
        return
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* the process is already gone */
        }
        finish()
      }, 5000)
      killTimer.unref?.()
    })
  }

  private _consume(chunk: string, stream: 'stdout' | 'stderr'): void {
    const key = stream === 'stdout' ? '_stdoutBuffer' : '_stderrBuffer'
    const combined = this[key] + chunk
    const lines = combined.split('\n')
    this[key] = lines.pop() ?? ''
    for (const line of lines) this._handleLogLine(line)
  }

  private _flushBuffers(): void {
    for (const buffer of [this._stdoutBuffer, this._stderrBuffer]) {
      if (buffer.trim()) this._handleLogLine(buffer)
    }
    this._stdoutBuffer = ''
    this._stderrBuffer = ''
  }

  private _handleLogLine(raw: string): void {
    const classified = classifySidecarLogLine(raw)
    if (!classified) return
    const entry: SyncLogEntry = {
      at: Date.now(),
      level: classified.level,
      message: classified.message
    }
    this._appendLog(entry)
    if (!this._child) return
    if (classified.event) this._handleEvent(classified.event, classified.message)
  }

  private _handleEvent(event: SidecarLogEvent, message: string): void {
    switch (event) {
      case 'ws-connected':
        this._lastError = undefined
        this._setPhase('authenticating')
        break
      case 'auth-ok':
        this._lastError = undefined
        this._setPhase(this._phase === 'syncing' ? 'syncing' : 'connected')
        break
      case 'auth-failed':
        this._setPhase('error', message)
        break
      case 'ws-closed':
        if (this._phase !== 'error') this._setPhase('disconnected')
        break
      case 'ws-reconnecting':
        if (this._phase !== 'error') this._setPhase('connecting')
        break
      case 'ws-gave-up':
        this._setPhase('error', message)
        break
      case 'sync-start':
        if (this._phase === 'connected') this._setPhase('syncing')
        break
      case 'sync-complete':
        this._lastSyncedAt = Date.now()
        this._lastError = undefined
        this._setPhase('connected')
        break
    }
  }

  private _appendLog(entry: SyncLogEntry): void {
    this._logs.push(entry)
    if (this._logs.length > MAX_LOGS) this._logs.splice(0, this._logs.length - MAX_LOGS)
    try {
      fs.appendFileSync(
        this._logPath,
        `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.message}\n`
      )
    } catch {
      /* logs are best-effort */
    }
    this._logAppends += 1
    if (this._logAppends % 200 === 0) this._rotateLogIfNeeded()
    this._options.onLog(entry)
  }

  private _rotateLogIfNeeded(): void {
    try {
      if (fs.statSync(this._logPath).size < LOG_FILE_LIMIT) return
      fs.renameSync(this._logPath, `${this._logPath}.1`)
    } catch {
      /* missing file or rename failure */
    }
  }

  private _startPolling(): void {
    if (this._pollTimer) return
    this._pollState()
    this._pollTimer = setInterval(() => this._pollState(), 2000)
    this._pollTimer.unref?.()
  }

  private _stopPolling(): void {
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
  }

  /**
   * The daemon has no control endpoint, so liveness is probed with signal 0.
   * WebSocket health itself comes from the daemon's own ping/pong (54s ping,
   * 90s pong timeout), which surfaces through its reconnect log lines.
   */
  private _startHeartbeat(child: ChildProcess): void {
    this._stopHeartbeat()
    this._heartbeatTimer = setInterval(() => {
      if (this._child !== child) {
        this._stopHeartbeat()
        return
      }
      const pid = child.pid
      if (pid === undefined || child.exitCode !== null) return
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          this._handleExit(child, null, null)
        }
      }
    }, HEARTBEAT_INTERVAL_MS)
    this._heartbeatTimer.unref?.()
  }

  private _stopHeartbeat(): void {
    if (!this._heartbeatTimer) return
    clearInterval(this._heartbeatTimer)
    this._heartbeatTimer = null
  }

  private _pollState(): void {
    const summary = readSidecarState(this._statePath)
    if (summary.revision !== this._stateRevision) {
      this._stateRevision = summary.revision
      this._options.onStateChange?.()
    }
    let changed = false
    if (
      summary.lastSyncedAt !== undefined &&
      (this._lastSyncedAt === undefined || summary.lastSyncedAt > this._lastSyncedAt)
    ) {
      this._lastSyncedAt = summary.lastSyncedAt
      changed = true
    }
    if (summary.pending !== this._pending) {
      this._pending = summary.pending
      changed = true
    }
    if (changed) this._publishStatus()
  }

  private _setPhase(phase: SidecarPhase, detail?: string): void {
    this._phase = phase
    if (phase === 'error' && detail) this._lastError = detail
    this._publishStatus()
  }

  private _clearRestartTimer(): void {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer)
      this._restartTimer = null
    }
  }

  private _publishStatus(): void {
    const state = phaseState(this._phase)
    const pendingSuffix = this._pending > 0 ? ` · ${this._pending} pending` : ''
    const next: SyncStatus = {
      state,
      message: `${PHASE_MESSAGES[this._phase]}${pendingSuffix}`,
      ...(this._lastSyncedAt !== undefined ? { lastSyncedAt: this._lastSyncedAt } : {}),
      ...(this._lastError ? { lastError: this._lastError } : {})
    }
    const serialized = JSON.stringify(next)
    if (serialized === this._emittedStatus) return
    this._emittedStatus = serialized
    this._status = next
    this._options.onStatus(next)
  }
}
