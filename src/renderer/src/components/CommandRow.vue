<script setup lang="ts">
import { computed } from 'vue'
import type { CommandDef, Project } from '../../../shared/types'
import { commandMenu } from '../actions'
import { runBadge } from '../format'
import { api, isActive, runInfo, selectCommand, state } from '../state'
import { attempt, openCommandDialog } from '../ui'
import Icon from './Icon.vue'
import StatusDot from './StatusDot.vue'

const props = defineProps<{ project: Project; command: CommandDef }>()

const info = computed(() => runInfo(props.command.id))
const active = computed(() => isActive(info.value.status))
const badge = computed(() => runBadge(info.value))
const selected = computed(() => state.selectedCommandId === props.command.id)

/** Buttons on a row also select it, so its output is in view. */
function run(action: (id: string) => Promise<void>): void {
  selectCommand(props.command.id)
  void attempt(() => action(props.command.id))
}
</script>

<template>
  <div
    class="cmd-row"
    :class="{ selected }"
    :data-command-id="command.id"
    :title="command.command"
    @click="selectCommand(command.id)"
    @dblclick="openCommandDialog(project.id, command.id)"
    @contextmenu.prevent="commandMenu(project, command)"
  >
    <StatusDot :status="info.status" :pending="info.restartAt !== null" />
    <span class="cmd-name">{{ command.name }}</span>
    <span v-if="badge" class="cmd-badge" :class="info.status">{{ badge }}</span>
    <div class="cmd-actions" @click.stop @dblclick.stop>
      <button v-if="!active" class="icon-btn" title="Start" @click="run(api.start)">
        <Icon name="play" :size="12" />
      </button>
      <button v-else class="icon-btn" title="Stop" :disabled="info.status === 'stopping'" @click="run(api.stop)">
        <Icon name="stop" :size="12" />
      </button>
      <button class="icon-btn" title="Restart" @click="run(api.restart)">
        <Icon name="restart" :size="12" />
      </button>
    </div>
  </div>
</template>
