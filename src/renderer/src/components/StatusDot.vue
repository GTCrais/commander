<script setup lang="ts">
import type { RunStatus } from '../../../shared/types'

defineProps<{ status: RunStatus; pending?: boolean }>()
</script>

<template>
  <span class="status-dot" :class="[status, { pending }]" :title="pending ? 'Restarting soon' : status" />
</template>
