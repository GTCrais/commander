<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { CommandInput } from '../../../../shared/types'
import { commandFolder, relativeFolder } from '../../format'
import { api, findCommandIn, findProject, groupOf, isActive, runInfo, selectCommand, state } from '../../state'
import { closeDialog, errorMessage } from '../../ui'
import Icon from '../Icon.vue'
import Modal from './Modal.vue'

const props = defineProps<{ projectId: string; commandId: string | null; groupId: string | null }>()

const project = findProject(props.projectId)
const existing = project && props.commandId ? findCommandIn(project, props.commandId) : null
const originalGroupId = existing && project ? (groupOf(project, existing.id)?.id ?? '') : (props.groupId ?? '')

const name = ref(existing?.name ?? '')
const command = ref(existing?.command ?? '')
const workingDir = ref(existing?.workingDir ?? '')
const envText = ref(
  existing
    ? Object.entries(existing.env)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n')
    : ''
)
const autoStart = ref(existing?.autoStart ?? true)
const autoRestart = ref(existing?.autoRestart ?? false)
const groupId = ref(originalGroupId)
const error = ref('')
const busy = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)

const groups = computed(() => findProject(props.projectId)?.groups ?? [])
const running = existing ? isActive(runInfo(existing.id).status) : false

onMounted(() => nameInput.value?.focus())

/** KEY=value per line; blank lines and # comments are skipped, surrounding quotes removed. */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return
    const eq = trimmed.indexOf('=')
    if (eq <= 0) throw new Error(`Environment variables, line ${index + 1}: use KEY=value.`)
    let value = trimmed.slice(eq + 1).trim()
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1)
    env[trimmed.slice(0, eq).trim()] = value
  })
  return env
}

async function browse(): Promise<void> {
  if (!project) return
  const start = commandFolder(project, workingDir.value.trim(), state.platform)
  const picked = await api.pickFolder(start)
  if (picked) workingDir.value = relativeFolder(project.path, picked, state.platform)
}

async function save(): Promise<void> {
  if (!project) return
  error.value = ''
  let env: Record<string, string>
  try {
    env = parseEnv(envText.value)
  } catch (err) {
    error.value = (err as Error).message
    return
  }
  const input: CommandInput = {
    name: name.value,
    command: command.value,
    workingDir: workingDir.value,
    env,
    autoStart: autoStart.value,
    autoRestart: autoRestart.value
  }
  busy.value = true
  try {
    if (existing) {
      await api.updateCommand(project.id, existing.id, input)
      if (groupId.value !== originalGroupId) await api.moveCommand(project.id, existing.id, groupId.value || null)
    } else {
      selectCommand(await api.createCommand(project.id, groupId.value || null, input))
    }
    closeDialog()
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal :title="existing ? 'Edit command' : 'New command'" wide @close="closeDialog" @submit="save">
    <div class="field-grid">
      <label class="field">
        <span>Name</span>
        <input ref="nameInput" v-model="name" placeholder="e.g. queue:work" spellcheck="false" />
      </label>
      <label class="field">
        <span>Group</span>
        <select v-model="groupId">
          <option value="">Ungrouped</option>
          <option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option>
        </select>
      </label>
    </div>
    <label class="field">
      <span>Command</span>
      <input v-model="command" class="mono" placeholder="e.g. php artisan queue:work" spellcheck="false" />
      <small v-if="state.platform === 'win32'" class="hint">Runs through cmd.exe, so <code>npm</code>, <code>pnpm</code>, <code>&amp;&amp;</code> and your PATH work as in a terminal.</small>
      <small v-else class="hint">Runs through your login shell, so <code>npm</code>, <code>pnpm</code>, <code>&amp;&amp;</code> and your PATH work as in Terminal.</small>
    </label>
    <label class="field">
      <span>Working folder</span>
      <div class="field-row">
        <input v-model="workingDir" class="mono" placeholder="The project folder" spellcheck="false" />
        <button type="button" class="btn" @click="browse"><Icon name="folder" :size="12" /> Browse…</button>
      </div>
      <small class="hint">Relative to the project folder, e.g. <code>frontend</code>. Leave empty for the project folder.</small>
    </label>
    <label class="field">
      <span>Environment variables</span>
      <textarea v-model="envText" class="mono" rows="3" placeholder="KEY=value, one per line" spellcheck="false" />
    </label>
    <label class="check">
      <input v-model="autoStart" type="checkbox" />
      <span>
        <strong>Start with the project</strong>
        <small class="hint">The project's Start button starts it. Leave off for one-off commands like <code>pnpm install</code>.</small>
      </span>
    </label>
    <label class="check">
      <input v-model="autoRestart" type="checkbox" />
      <span>
        <strong>Restart automatically</strong>
        <small class="hint">Starts it again whenever it exits on its own, waiting longer each time it keeps failing.</small>
      </span>
    </label>
    <p v-if="running" class="form-note">This command is running. Changes apply the next time it starts.</p>
    <p v-if="error" class="form-error">{{ error }}</p>
    <template #actions>
      <button type="button" class="btn" @click="closeDialog">Cancel</button>
      <button type="submit" class="btn btn-primary" :disabled="busy || !command.trim()">
        {{ existing ? 'Save' : 'Add command' }}
      </button>
    </template>
  </Modal>
</template>
