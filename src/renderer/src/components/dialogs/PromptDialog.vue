<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { PromptDialog } from '../../ui'
import Modal from './Modal.vue'

const props = defineProps<{ dialog: PromptDialog }>()
const value = ref(props.dialog.value)
const input = ref<HTMLInputElement | null>(null)

onMounted(() => {
  input.value?.focus()
  input.value?.select()
})

function submit(): void {
  if (value.value.trim()) props.dialog.resolve(value.value.trim())
}
</script>

<template>
  <Modal :title="dialog.title" @close="dialog.resolve(null)" @submit="submit">
    <label class="field">
      <span>{{ dialog.label }}</span>
      <input ref="input" v-model="value" :placeholder="dialog.placeholder" spellcheck="false" />
    </label>
    <template #actions>
      <button type="button" class="btn" @click="dialog.resolve(null)">Cancel</button>
      <button type="submit" class="btn btn-primary" :disabled="!value.trim()">{{ dialog.confirmLabel }}</button>
    </template>
  </Modal>
</template>
