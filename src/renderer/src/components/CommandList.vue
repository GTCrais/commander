<script setup lang="ts">
import { VueDraggable } from 'vue-draggable-plus'
import type { CommandDef, Project } from '../../../shared/types'
import { state } from '../state'
import CommandRow from './CommandRow.vue'

defineProps<{ project: Project; emptyText?: string }>()
const list = defineModel<CommandDef[]>('list', { required: true })
const emit = defineEmits<{ changed: [] }>()

function onStart(): void {
  state.draggingCommand = true
}

function onEnd(): void {
  state.draggingCommand = false
  emit('changed')
}
</script>

<template>
  <div class="cmd-list-wrap">
    <!-- Every command list shares the "commands" group, so rows can be dragged between groups. -->
    <VueDraggable
      v-model="list"
      class="cmd-list"
      :class="{ 'is-empty': !list.length }"
      group="commands"
      :animation="150"
      filter=".cmd-actions"
      :prevent-on-filter="false"
      ghost-class="drag-ghost"
      chosen-class="drag-chosen"
      @start="onStart"
      @end="onEnd"
    >
      <CommandRow v-for="command in list" :key="command.id" :project="project" :command="command" />
    </VueDraggable>
    <div v-if="!list.length" class="cmd-list-empty">{{ emptyText ?? 'Drag commands here' }}</div>
  </div>
</template>
