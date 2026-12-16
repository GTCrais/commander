<script setup lang="ts">
import { computed } from 'vue'
import type { Group, Project } from '../../../shared/types'
import { groupMenu } from '../actions'
import { api, summarize } from '../state'
import { attempt } from '../ui'
import CommandList from './CommandList.vue'
import GroupControls from './GroupControls.vue'
import Icon from './Icon.vue'

const props = defineProps<{ project: Project; group: Group }>()
const emit = defineEmits<{ changed: [] }>()

const summary = computed(() => summarize(props.group.commands))

function toggle(): void {
  void attempt(() => api.setGroupCollapsed(props.project.id, props.group.id, !props.group.collapsed))
}
</script>

<template>
  <div class="group" :class="{ collapsed: group.collapsed }" :data-group-id="group.id">
    <div class="group-header" @click="toggle" @contextmenu.prevent="groupMenu(project, group)">
      <span class="group-grip" title="Drag to reorder groups" @click.stop>
        <Icon name="grip" :size="12" />
      </span>
      <span class="group-caret">
        <Icon :name="group.collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
      </span>
      <span class="group-name" :title="group.name">{{ group.name }}</span>
      <span class="group-count" :class="summary.tone" :title="`${summary.running} of ${summary.total} running`">
        {{ summary.running }}/{{ summary.total }}
      </span>
      <span class="header-spacer" />
      <GroupControls :project-id="project.id" :group-id="group.id" :commands="group.commands" />
      <button class="icon-btn" title="Group options" @click.stop="groupMenu(project, group)">
        <Icon name="more" :size="12" />
      </button>
    </div>
    <CommandList
      v-show="!group.collapsed"
      v-model:list="group.commands"
      :project="project"
      @changed="emit('changed')"
    />
  </div>
</template>
