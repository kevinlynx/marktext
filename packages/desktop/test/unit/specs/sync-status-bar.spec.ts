import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../../../static/locales/en.json'
import type {
  SyncDocumentStatus,
  SyncStatus,
  SyncVaultContext,
  VaultSyncConfig
} from '../../../src/shared/types/sync'
import SyncStatusBar from '../../../src/renderer/src/components/syncStatusBar/index.vue'

const config: VaultSyncConfig = {
  enabled: true,
  serverUrl: 'https://sync.example.com',
  clientType: 'MarkText',
  vault: 'notes',
  excludeFolders: [],
  excludeExtensions: []
}

const status = (state: SyncStatus['state'], extra: Partial<SyncStatus> = {}): SyncStatus => ({
  state,
  message: state,
  ...extra
})

const documentStatus = (
  state: SyncDocumentStatus['state'],
  reason: SyncDocumentStatus['reason'],
  extra: Partial<SyncDocumentStatus> = {}
): SyncDocumentStatus => ({
  state,
  reason,
  ...extra
})

const context = (nextConfig: VaultSyncConfig, nextStatus: SyncStatus): SyncVaultContext => ({
  vaultRoot: '/vault',
  config: nextConfig,
  status: nextStatus
})

const defaultProps = {
  documentOpen: true,
  filePathname: '/vault/demo.md',
  fileName: 'demo.md',
  saved: true
}

let app: App | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const settle = async(): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

const mount = (
  initial: SyncVaultContext,
  initialDocumentStatus: SyncDocumentStatus = documentStatus('synced', 'synced'),
  initialProps: Partial<typeof defaultProps> = {}
) => {
  const statusHandlers = new Set<(status: SyncStatus) => void>()
  const contextHandlers = new Set<() => void>()
  const documentHandlers = new Set<() => void>()
  const send = vi.fn()
  let current = initial
  let currentDocumentStatus = initialDocumentStatus
  const getContext = vi.fn(async() => current)
  const getDocumentStatus = vi.fn(async() => currentDocumentStatus)
  const sync = {
    getContext,
    getDocumentStatus,
    updateConfig: vi.fn(),
    getLogs: vi.fn(),
    clearLogs: vi.fn(),
    onLog: vi.fn(() => () => undefined),
    onStatus: (handler: (status: SyncStatus) => void) => {
      statusHandlers.add(handler)
      return () => statusHandlers.delete(handler)
    },
    onContextChanged: (handler: () => void) => {
      contextHandlers.add(handler)
      return () => contextHandlers.delete(handler)
    },
    onDocumentsChanged: (handler: () => void) => {
      documentHandlers.add(handler)
      return () => documentHandlers.delete(handler)
    }
  }
  Object.assign(window, {
    sync,
    electron: { ipcRenderer: { send } }
  })

  const props = reactive({ ...defaultProps, ...initialProps })
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp({ render: () => h(SyncStatusBar, props) })
  app.use(createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } }))
  app.mount(root)

  return {
    root,
    props,
    send,
    getContext,
    getDocumentStatus,
    emitStatus(next: SyncStatus) {
      for (const handler of statusHandlers) handler(next)
    },
    setDocumentStatus(next: SyncDocumentStatus) {
      currentDocumentStatus = next
    },
    emitDocumentsChanged() {
      for (const handler of documentHandlers) handler()
    },
    async changeContext(next: SyncVaultContext): Promise<void> {
      current = next
      for (const handler of contextHandlers) handler()
      await settle()
    }
  }
}

describe('sync status bar', () => {
  it('stays hidden when the vault sync is disabled', async() => {
    const { root } = mount(context({ ...config, enabled: false }, status('disabled')))
    await settle()
    expect(root.querySelector('.sync-status-bar')).toBeNull()
  })

  it('stays hidden when no document is open', async() => {
    const { root } = mount(
      context(config, status('connected')),
      documentStatus('synced', 'synced'),
      { documentOpen: false }
    )
    await settle()
    expect(root.querySelector('.sync-status-bar')).toBeNull()
  })

  it('shows the active document status and follows updates', async() => {
    const { root, emitDocumentsChanged, setDocumentStatus } = mount(
      context(config, status('connected')),
      documentStatus('synced', 'synced')
    )
    await settle()
    const bar = root.querySelector('.sync-status-bar')
    expect(bar?.getAttribute('data-state')).toBe('synced')
    expect(bar?.textContent).toContain('demo.md · Synced')
    expect(bar?.querySelector('button')?.getAttribute('title')).toContain(
      'Up to date with the server'
    )

    setDocumentStatus(documentStatus('syncing', 'pending'))
    emitDocumentsChanged()
    await settle()
    expect(bar?.getAttribute('data-state')).toBe('syncing')
    expect(bar?.textContent).toContain('demo.md · Syncing')
    expect(bar?.querySelector('button')?.getAttribute('title')).toContain(
      'Changes are waiting to be synchronized'
    )

    setDocumentStatus(documentStatus('error', 'syncError', { lastError: 'Write failed' }))
    emitDocumentsChanged()
    await settle()
    expect(bar?.getAttribute('data-state')).toBe('error')
    expect(bar?.textContent).toContain('demo.md · Error')
    expect(bar?.querySelector('button')?.getAttribute('title')).toContain('Write failed')
  })

  it('refreshes the document status when the document is saved or changed', async() => {
    const { root, props, getDocumentStatus, setDocumentStatus } = mount(
      context(config, status('connected')),
      documentStatus('unsynced', 'dirty'),
      { saved: false }
    )
    await settle()
    expect(root.querySelector('.sync-status-bar')?.textContent).toContain('demo.md · Not synced')
    expect(root.querySelector('.sync-status-bar button')?.getAttribute('title')).toContain(
      'Unsaved changes'
    )
    expect(getDocumentStatus).toHaveBeenLastCalledWith('/vault/demo.md', true)

    setDocumentStatus(documentStatus('syncing', 'pending'))
    props.saved = true
    await settle()
    expect(getDocumentStatus).toHaveBeenLastCalledWith('/vault/demo.md', false)
    expect(root.querySelector('.sync-status-bar')?.textContent).toContain('demo.md · Syncing')

    setDocumentStatus(documentStatus('unsynced', 'outsideVault'))
    props.filePathname = '/outside/demo.md'
    await settle()
    expect(getDocumentStatus).toHaveBeenLastCalledWith('/outside/demo.md', false)
    expect(root.querySelector('.sync-status-bar')?.textContent).toContain('demo.md · Not synced')
  })

  it('refreshes on connection status updates', async() => {
    const { root, emitStatus, setDocumentStatus, getDocumentStatus } = mount(
      context(config, status('connected'))
    )
    await settle()
    setDocumentStatus(documentStatus('error', 'connectionError', { lastError: 'Auth failed' }))
    emitStatus(status('error', { lastError: 'Auth failed' }))
    await settle()
    expect(getDocumentStatus).toHaveBeenCalledTimes(2)
    expect(root.querySelector('.sync-status-bar')?.getAttribute('data-state')).toBe('error')
    expect(root.querySelector('.sync-status-bar button')?.getAttribute('title')).toContain(
      'Auth failed'
    )
  })

  it('opens sync settings when clicked', async() => {
    const { root, send } = mount(context(config, status('connected')))
    await settle()
    root.querySelector<HTMLButtonElement>('.sync-status-bar__button')?.click()
    expect(send).toHaveBeenCalledWith('mt::open-setting-window', 'sync')
  })

  it('updates visibility when the vault context changes', async() => {
    const { root, changeContext } = mount(
      context({ ...config, enabled: false }, status('disabled'))
    )
    await settle()
    expect(root.querySelector('.sync-status-bar')).toBeNull()

    await changeContext(context(config, status('connected')))
    expect(root.querySelector('.sync-status-bar')?.textContent).toContain('demo.md · Synced')
  })
})
