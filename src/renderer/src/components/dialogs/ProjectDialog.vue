<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { baseName } from '../../format'
import { api, findProject, selectProject, state } from '../../state'
import { closeDialog, errorMessage } from '../../ui'
import Icon from '../Icon.vue'
import Modal from './Modal.vue'

const props = defineProps<{ projectId: string | null }>()

const existing = findProject(props.projectId)
const name = ref(existing?.name ?? '')
const folder = ref(existing?.path ?? '')
const error = ref('')
const busy = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const folderPlaceholder = state.platform === 'win32' ? 'C:\\path\\to\\project' : '/Users/you/code/project'

onMounted(() => nameInput.value?.focus())

async function browse(): Promise<void> {
  const picked = await api.pickFolder(folder.value || undefined)
  if (!picked) return
  folder.value = picked
  if (!name.value.trim()) name.value = baseName(picked)
}

async function save(): Promise<void> {
  error.value = ''
  busy.value = true
  try {
    const input = { name: name.value, path: folder.value }
    if (existing) {
      await api.updateProject(existing.id, input)
    } else {
      selectProject(await api.createProject(input))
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
  <Modal :title="existing ? 'Edit project' : 'New project'" @close="closeDialog" @submit="save">
    <label class="field">
      <span>Name</span>
      <input ref="nameInput" v-model="name" placeholder="Defaults to the folder name" spellcheck="false" />
    </label>
    <label class="field">
      <span>Folder</span>
      <div class="field-row">
        <input v-model="folder" class="mono" :placeholder="folderPlaceholder" spellcheck="false" />
        <button type="button" class="btn" @click="browse"><Icon name="folder" :size="12" /> Browse…</button>
      </div>
      <small class="hint">Commands run in this folder unless they set their own.</small>
    </label>
    <p v-if="error" class="form-error">{{ error }}</p>
    <template #actions>
      <button type="button" class="btn" @click="closeDialog">Cancel</button>
      <button type="submit" class="btn btn-primary" :disabled="busy || !folder.trim()">
        {{ existing ? 'Save' : 'Add project' }}
      </button>
    </template>
  </Modal>
</template>
