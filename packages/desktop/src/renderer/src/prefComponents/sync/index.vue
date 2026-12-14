<template>
  <div class="pref-sync">
    <h4 v-if="!embedded">
      {{ t('preferences.sync.title') }}
    </h4>
    <compound>
      <template #head>
        <h6 class="title">
          {{ t('preferences.sync.apiToken') }}
        </h6>
      </template>
      <template #children>
        <setting-row
          :description="t('preferences.sync.apiToken')"
          :notes="t('preferences.sync.apiTokenNote')"
        >
          <template #default>
            <el-input
              v-model="tokenDraft"
              type="password"
              show-password
              clearable
              @change="saveToken"
            />
          </template>
        </setting-row>
      </template>
    </compound>

    <template v-if="vaultRoot && config">
      <compound>
        <template #head>
          <h6 class="title">
            {{ t('preferences.sync.connection') }}
          </h6>
        </template>
        <template #children>
          <setting-note>
            {{ t('preferences.sync.folderNote') }}
            <code class="sync-config-path">{{ configPath }}</code>
          </setting-note>
          <setting-note v-if="configError">
            {{ t('preferences.sync.loadError', { error: configError }) }}
          </setting-note>
          <bool
            id="setting-syncEnabled"
            :description="t('preferences.sync.enable')"
            :notes="t('preferences.sync.enableNote')"
            :bool="config.enabled"
            :on-change="(value) => setConfigField('enabled', value)"
          />
          <text-box
            id="setting-syncServerUrl"
            :description="t('preferences.sync.serverUrl')"
            :input="config.serverUrl"
            :default-value="'https://sync.example.com'"
            :on-change="(value) => setConfigField('serverUrl', value)"
          />
          <text-box
            id="setting-syncClientType"
            :description="t('preferences.sync.clientType')"
            :notes="t('preferences.sync.clientTypeNote')"
            :input="config.clientType"
            :default-value="'MarkText'"
            :on-change="(value) => setConfigField('clientType', value)"
          />
          <text-box
            id="setting-syncVault"
            :description="t('preferences.sync.vault')"
            :notes="t('preferences.sync.vaultNote')"
            :input="config.vault"
            :on-change="(value) => setConfigField('vault', value)"
          />
          <setting-row
            :description="t('preferences.sync.excludeFolders')"
            :notes="t('preferences.sync.excludeFoldersNote')"
          >
            <template #default>
              <el-input
                v-model="excludeFoldersDraft"
                type="textarea"
                :rows="3"
                spellcheck="false"
              />
            </template>
          </setting-row>
          <setting-row
            :description="t('preferences.sync.excludeExtensions')"
            :notes="t('preferences.sync.excludeExtensionsNote')"
          >
            <template #default>
              <el-input
                v-model="excludeExtensionsDraft"
                type="textarea"
                :rows="3"
                spellcheck="false"
              />
            </template>
          </setting-row>
        </template>
      </compound>

      <compound>
        <template #head>
          <h6 class="title">
            {{ t('preferences.sync.status') }}
          </h6>
        </template>
        <template #children>
          <setting-row
            :description="t('preferences.sync.status')"
            :notes="statusDetail"
          >
            <template #default>
              <div class="sync-actions">
                <span
                  class="sync-state"
                  :data-state="status.state"
                >
                  {{ stateLabel }}
                </span>
                <el-button
                  size="small"
                  type="primary"
                  @click="applySettings"
                >
                  {{ t('preferences.sync.apply') }}
                </el-button>
              </div>
            </template>
          </setting-row>
          <setting-note>
            {{ t('preferences.sync.applyNote') }}
          </setting-note>
        </template>
      </compound>

      <compound>
        <template #head>
          <h6 class="title">
            {{ t('preferences.sync.logs') }}
          </h6>
        </template>
        <template #children>
          <setting-note>
            {{ t('preferences.sync.logsNote') }}
          </setting-note>
          <div class="sync-log-toolbar">
            <el-button
              size="small"
              @click="loadLogs"
            >
              {{ t('preferences.sync.refresh') }}
            </el-button>
            <el-button
              size="small"
              :disabled="logs.length === 0"
              @click="clearLogs"
            >
              {{ t('preferences.sync.clear') }}
            </el-button>
          </div>
          <div
            ref="logViewport"
            class="sync-log-list"
          >
            <p
              v-if="logs.length === 0"
              class="sync-log-empty"
            >
              {{ t('preferences.sync.logsEmpty') }}
            </p>
            <div
              v-for="(entry, index) in logs"
              :key="index"
              class="sync-log-entry"
              :data-level="entry.level"
            >
              <span class="sync-log-time">{{ formatLogTime(entry.at) }}</span>
              <span class="sync-log-dot" />
              <span class="sync-log-message">{{ entry.message }}</span>
            </div>
          </div>
        </template>
      </compound>
    </template>

    <compound v-else>
      <template #head>
        <h6 class="title">
          {{ t('preferences.sync.connection') }}
        </h6>
      </template>
      <template #children>
        <setting-note>
          {{ t('preferences.sync.noVault') }}
        </setting-note>
      </template>
    </compound>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import type {
  SyncLogEntry,
  SyncStatus,
  SyncVaultContext,
  VaultSyncConfig
} from '@shared/types/sync'
import { usePreferencesStore } from '@/store/preferences'
import Compound from '../common/compound/index.vue'
import Bool from '../common/bool/index.vue'
import TextBox from '../common/textBox/index.vue'
import SettingRow from '../common/settingRow.vue'
import SettingNote from '../common/settingNote.vue'

defineProps<{ embedded?: boolean }>()

const { t } = useI18n()
const preferences = usePreferencesStore()
const { syncApiToken } = storeToRefs(preferences)

const vaultRoot = ref<string | null>(null)
const config = ref<VaultSyncConfig | null>(null)
const configError = ref('')
const tokenDraft = ref(syncApiToken.value)
const excludeFoldersDraft = ref('')
const excludeExtensionsDraft = ref('')
const status = ref<SyncStatus>({
  state: 'disabled',
  message: ''
})
let unsubscribe: (() => void) | null = null
let unsubscribeLog: (() => void) | null = null
let unsubscribeContext: (() => void) | null = null
const logs = ref<SyncLogEntry[]>([])
const logViewport = ref<HTMLElement | null>(null)

watch(syncApiToken, (value) => {
  tokenDraft.value = value
})

const configPath = computed(() =>
  vaultRoot.value ? `${vaultRoot.value}/.marktext/vault.json` : ''
)
const stateLabel = computed(() => t(`preferences.sync.states.${status.value.state}`))
const statusDetail = computed(() => {
  const parts = [status.value.message]
  if (status.value.lastSyncedAt) {
    parts.push(
      t('preferences.sync.lastSynced', {
        time: new Date(status.value.lastSyncedAt).toLocaleString()
      })
    )
  }
  if (status.value.lastError) parts.push(status.value.lastError)
  return parts.filter(Boolean).join(' · ')
})
const setPreference = (type: string, value: unknown): void => {
  preferences.SET_SINGLE_PREFERENCE({ type, value })
}

const setConfigField = (key: keyof VaultSyncConfig, value: unknown): void => {
  if (!config.value) return
  ;(config.value as unknown as Record<string, unknown>)[key] = value
}

const saveToken = (): void => {
  setPreference('syncApiToken', tokenDraft.value.trim())
}

const toLines = (value: string): string[] =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

const applySettings = async (): Promise<void> => {
  const current = config.value
  if (!current) return
  const next = await window.sync.updateConfig(
    {
      ...current,
      excludeFolders: toLines(excludeFoldersDraft.value),
      excludeExtensions: toLines(excludeExtensionsDraft.value)
    },
    tokenDraft.value.trim()
  )
  applyContext(next)
  await loadLogs()
}

const formatLogTime = (at: number): string => new Date(at).toLocaleString()

const scrollLogsToEnd = async (): Promise<void> => {
  await nextTick()
  const viewport = logViewport.value
  if (viewport) viewport.scrollTop = viewport.scrollHeight
}

const loadLogs = async (): Promise<void> => {
  logs.value = await window.sync.getLogs()
  await scrollLogsToEnd()
}

const clearLogs = async (): Promise<void> => {
  await window.sync.clearLogs()
  logs.value = []
}

const applyContext = (context: SyncVaultContext): void => {
  vaultRoot.value = context.vaultRoot
  config.value = context.config ? { ...context.config } : null
  configError.value = context.configError ?? ''
  if (context.config) {
    excludeFoldersDraft.value = context.config.excludeFolders.join('\n')
    excludeExtensionsDraft.value = context.config.excludeExtensions.join('\n')
  }
  status.value = context.status
}

const loadContext = async (): Promise<void> => {
  applyContext(await window.sync.getContext())
  logs.value = []
  await loadLogs()
}

onMounted(async () => {
  unsubscribe = window.sync.onStatus((next) => {
    status.value = next
  })
  unsubscribeLog = window.sync.onLog((entry) => {
    logs.value.push(entry)
    if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500)
    void scrollLogsToEnd()
  })
  unsubscribeContext = window.sync.onContextChanged(() => {
    void loadContext()
  })
  await loadContext()
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
  unsubscribeLog?.()
  unsubscribeLog = null
  unsubscribeContext?.()
  unsubscribeContext = null
})
</script>

<style>
.pref-sync .sync-config-path {
  display: block;
  margin-top: 4px;
  word-break: break-all;
}

.pref-sync .sync-log-toolbar {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin: 8px 0;
}

.pref-sync .sync-log-list {
  max-height: 260px;
  overflow: auto;
  padding: 8px 10px;
  border: 1px solid var(--editorColor10);
  border-radius: 4px;
  background: var(--editorColor04);
  font-family: var(--codeFontFamily, monospace);
  font-size: 12px;
}

.pref-sync .sync-log-empty {
  margin: 4px 0;
  color: var(--editorColor50);
}

.pref-sync .sync-log-entry {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 2px 0;
  color: var(--editorColor);
  word-break: break-word;
}

.pref-sync .sync-log-time {
  flex: none;
  color: var(--editorColor50);
}

.pref-sync .sync-log-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--editorColor30);
}

.pref-sync .sync-log-entry[data-level='warn'] .sync-log-dot {
  background: #e6a23c;
}

.pref-sync .sync-log-entry[data-level='error'] .sync-log-dot {
  background: var(--deleteColor);
}

.pref-sync .sync-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.pref-sync .sync-state {
  font-size: 13px;
  color: var(--editorColor50);
  text-transform: capitalize;
}

.pref-sync .sync-state[data-state='connected'] {
  color: var(--themeColor);
}

.pref-sync .sync-state[data-state='error'] {
  color: var(--deleteColor);
}
</style>
