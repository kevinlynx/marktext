<template>
  <div
    v-if="visible"
    class="sync-status-bar"
    role="status"
    :data-state="documentState"
  >
    <button
      type="button"
      class="sync-status-bar__button"
      :title="tooltip"
      :aria-label="label"
      @click="openSyncSettings"
    >
      <span class="sync-status-bar__dot" />
      <span class="sync-status-bar__text">{{ label }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type {
  SyncDocumentStatus,
  SyncStatus,
  VaultSyncConfig
} from '@shared/types/sync'

const props = defineProps<{
  documentOpen: boolean
  filePathname?: string
  fileName?: string
  saved: boolean
}>()

const { t } = useI18n()
const config = ref<VaultSyncConfig | null>(null)
const connectionStatus = ref<SyncStatus>({
  state: 'disabled',
  message: ''
})
const documentStatus = ref<SyncDocumentStatus | null>(null)
let stopStatus: (() => void) | null = null
let stopContext: (() => void) | null = null
let stopDocuments: (() => void) | null = null
let requestId = 0

const visible = computed(() => !!config.value?.enabled && props.documentOpen)
const documentState = computed(() => documentStatus.value?.state ?? 'unsynced')
const stateLabel = computed(() => t(`preferences.sync.documentStates.${documentState.value}`))
const displayName = computed(() => props.fileName?.trim() ?? '')
const label = computed(() => {
  const name = displayName.value
  return name ? `${name} · ${stateLabel.value}` : stateLabel.value
})
const tooltip = computed(() => {
  const parts = [
    displayName.value ? `${displayName.value}: ${stateLabel.value}` : stateLabel.value
  ]
  if (documentStatus.value) {
    parts.push(t(`preferences.sync.documentReasons.${documentStatus.value.reason}`))
    if (documentStatus.value.lastError) parts.push(documentStatus.value.lastError)
  }
  if (
    connectionStatus.value.state === 'error' &&
    connectionStatus.value.lastError &&
    documentStatus.value?.lastError !== connectionStatus.value.lastError
  ) {
    parts.push(connectionStatus.value.lastError)
  }
  return parts.join('\n')
})

const refreshDocumentStatus = async (): Promise<void> => {
  const token = ++requestId
  if (!visible.value) {
    documentStatus.value = null
    return
  }
  const next = await window.sync.getDocumentStatus(props.filePathname ?? '', !props.saved)
  if (token !== requestId) return
  documentStatus.value = next
}

const applyContext = (context: { config: VaultSyncConfig | null; status: SyncStatus }): void => {
  config.value = context.config
  connectionStatus.value = context.status
}

const loadContext = async (): Promise<void> => {
  const context = await window.sync.getContext()
  applyContext(context)
}

const openSyncSettings = (): void => {
  window.electron.ipcRenderer.send('mt::open-setting-window', 'sync')
}

watch(
  () => [props.documentOpen, props.filePathname, props.saved],
  () => {
    void refreshDocumentStatus()
  }
)

onMounted(async () => {
  stopStatus = window.sync.onStatus((next) => {
    connectionStatus.value = next
    void refreshDocumentStatus()
  })
  stopContext = window.sync.onContextChanged(() => {
    void loadContext().then(() => refreshDocumentStatus())
  })
  stopDocuments = window.sync.onDocumentsChanged(() => {
    void refreshDocumentStatus()
  })
  await loadContext()
  await refreshDocumentStatus()
})

onBeforeUnmount(() => {
  requestId += 1
  stopStatus?.()
  stopStatus = null
  stopContext?.()
  stopContext = null
  stopDocuments?.()
  stopDocuments = null
})
</script>

<style scoped>
.sync-status-bar {
  flex: none;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  box-sizing: border-box;
  border-top: 1px solid var(--editorColor10);
  background: var(--editorBgColor);
}

.sync-status-bar__button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 20px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--editorColor50);
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}

.sync-status-bar__button:hover,
.sync-status-bar__button:focus-visible {
  background: var(--sideBarBgColor);
  color: var(--sideBarTitleColor);
}

.sync-status-bar__button:focus-visible {
  outline: 1px solid var(--themeColor);
  outline-offset: 1px;
}

.sync-status-bar__dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--editorColor30);
}

.sync-status-bar[data-state='synced'] .sync-status-bar__dot {
  background: var(--themeColor);
}

.sync-status-bar[data-state='syncing'] .sync-status-bar__dot {
  background: var(--highlightThemeColor, var(--themeColor));
  animation: sync-status-pulse 1.2s ease-in-out infinite;
}

.sync-status-bar[data-state='error'] .sync-status-bar__dot {
  background: var(--deleteColor);
}

.sync-status-bar[data-state='error'] .sync-status-bar__button {
  color: var(--deleteColor);
}

@keyframes sync-status-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sync-status-bar__dot {
    animation: none;
  }
}
</style>
