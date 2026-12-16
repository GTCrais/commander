<script setup lang="ts">
import { dismissToast, ui } from '../ui'
</script>

<template>
  <div class="toasts" aria-live="polite">
    <div v-for="item in ui.toasts" :key="item.id" class="toast" :class="item.tone" @click="dismissToast(item.id)">
      {{ item.message }}
    </div>
  </div>
</template>
