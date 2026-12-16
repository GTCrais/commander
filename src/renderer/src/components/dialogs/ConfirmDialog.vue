<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { ConfirmDialog } from '../../ui'
import Modal from './Modal.vue'

defineProps<{ dialog: ConfirmDialog }>()
const confirmButton = ref<HTMLButtonElement | null>(null)

onMounted(() => confirmButton.value?.focus())
</script>

<template>
  <Modal :title="dialog.title" @close="dialog.resolve(false)" @submit="dialog.resolve(true)">
    <p class="confirm-message">{{ dialog.message }}</p>
    <template #actions>
      <button type="button" class="btn" @click="dialog.resolve(false)">Cancel</button>
      <button ref="confirmButton" type="submit" class="btn" :class="dialog.danger ? 'btn-danger' : 'btn-primary'">
        {{ dialog.confirmLabel }}
      </button>
    </template>
  </Modal>
</template>
