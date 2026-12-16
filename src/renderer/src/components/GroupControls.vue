<script setup lang="ts">
import { computed } from 'vue'
import type { CommandDef } from '../../../shared/types'
import { api, isActive, isRestartable, runInfo } from '../state'
import { attempt } from '../ui'
import Icon from './Icon.vue'

const props = defineProps<{ projectId: string; groupId: string; commands: CommandDef[] }>()

const canStart = computed(() => props.commands.some((c) => !isActive(runInfo(c.id).status)))
const canStop = computed(() =>
  props.commands.some((c) => isActive(runInfo(c.id).status) || runInfo(c.id).restartAt !== null)
)
const canRestart = computed(() => props.commands.some((c) => isRestartable(runInfo(c.id))))
</script>

<template>
  <div class="group-actions" @click.stop @dblclick.stop>
    <button
      class="icon-btn"
      title="Start the commands in this group that aren't running"
      :disabled="!canStart"
      @click="attempt(() => api.startGroup(projectId, groupId))"
    >
      <Icon name="play" :size="12" />
    </button>
    <button
      class="icon-btn"
      title="Stop this group"
      :disabled="!canStop"
      @click="attempt(() => api.stopGroup(projectId, groupId))"
    >
      <Icon name="stop" :size="12" />
    </button>
    <button
      class="icon-btn"
      title="Restart this group's running and crashed commands. Other groups keep running."
      :disabled="!canRestart"
      @click="attempt(() => api.restartGroup(projectId, groupId))"
    >
      <Icon name="restart" :size="12" />
    </button>
  </div>
</template>
