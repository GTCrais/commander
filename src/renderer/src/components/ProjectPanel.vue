<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { VueDraggable } from 'vue-draggable-plus'
import { UNGROUPED, type Layout, type Project } from '../../../shared/types'
import { addGroup, projectMenu } from '../actions'
import { allCommands, api, isActive, runInfo, state, summarize } from '../state'
import { attempt, errorMessage, openCommandDialog, toast } from '../ui'
import CommandList from './CommandList.vue'
import GroupControls from './GroupControls.vue'
import GroupSection from './GroupSection.vue'
import Icon from './Icon.vue'

const props = defineProps<{ project: Project }>()

const commands = computed(() => allCommands(props.project))
const summary = computed(() => summarize(commands.value))
const ungroupedSummary = computed(() => summarize(props.project.commands))
const startable = computed(() => commands.value.filter((c) => c.autoStart && !isActive(runInfo(c.id).status)))
const hasGroups = computed(() => props.project.groups.length > 0)
// The ungrouped list is hidden when empty, except while dragging so commands can be dropped out of a group.
const showUngrouped = computed(
  () => props.project.commands.length > 0 || (hasGroups.value && state.draggingCommand)
)

const startTitle = computed(() =>
  startable.value.length
    ? `Start ${startable.value.length} command${startable.value.length === 1 ? '' : 's'} marked "Start with the project"`
    : 'Nothing to start: every command marked "Start with the project" is running'
)

/** After a drag and drop: send the new order of everything in this project. */
async function commitLayout(): Promise<void> {
  await nextTick()
  const project = props.project
  const layout: Layout = {
    commands: project.commands.map((c) => c.id),
    groups: project.groups.map((g) => ({ id: g.id, commandIds: g.commands.map((c) => c.id) }))
  }
  try {
    await api.setLayout(project.id, layout)
  } catch (err) {
    toast(errorMessage(err), 'error')
    state.config = await api.getConfig()
  }
}
</script>

<template>
  <section class="project-panel">
    <header class="panel-header">
      <div class="panel-title-row">
        <h1 class="panel-title" :title="project.name">{{ project.name }}</h1>
        <button class="icon-btn" title="Project options" @click="projectMenu(project)">
          <Icon name="more" />
        </button>
      </div>
      <div class="panel-path" :title="project.path">
        <Icon name="folder" :size="12" />
        <span>{{ project.path }}</span>
      </div>
      <div class="panel-toolbar">
        <button
          class="btn btn-primary"
          :disabled="!startable.length"
          :title="startTitle"
          @click="attempt(() => api.startProject(project.id))"
        >
          <Icon name="play" :size="12" /> Start
        </button>
        <button class="btn" :disabled="!summary.running" @click="attempt(() => api.stopProject(project.id))">
          <Icon name="stop" :size="12" /> Stop all
        </button>
        <span class="toolbar-spacer" />
        <button class="btn" title="Add a command" @click="openCommandDialog(project.id, null, null)">
          <Icon name="plus" :size="12" /> Command
        </button>
        <button class="btn" title="Add a group" @click="addGroup(project)">
          <Icon name="plus" :size="12" /> Group
        </button>
      </div>
    </header>

    <div class="panel-list">
      <div v-if="!commands.length && !hasGroups" class="empty">
        <h2>No commands yet</h2>
        <p>Add the commands you run for this project, like <code>npm run dev</code> or <code>php artisan queue:work</code>.</p>
        <button class="btn btn-primary" @click="openCommandDialog(project.id, null, null)">
          <Icon name="plus" :size="12" /> Add command
        </button>
      </div>

      <VueDraggable
        v-model="project.groups"
        class="group-list"
        handle=".group-grip"
        group="groups"
        :animation="150"
        ghost-class="drag-ghost"
        @end="commitLayout"
      >
        <GroupSection
          v-for="group in project.groups"
          :key="group.id"
          :project="project"
          :group="group"
          @changed="commitLayout"
        />
      </VueDraggable>

      <div v-show="showUngrouped" class="group ungrouped">
        <div v-if="hasGroups" class="group-header static">
          <span class="group-caret" />
          <span class="group-name">Ungrouped</span>
          <span
            v-if="project.commands.length"
            class="group-count"
            :class="ungroupedSummary.tone"
            :title="`${ungroupedSummary.running} of ${ungroupedSummary.total} running`"
          >
            {{ ungroupedSummary.running }}/{{ ungroupedSummary.total }}
          </span>
          <span class="header-spacer" />
          <GroupControls
            v-if="project.commands.length"
            :project-id="project.id"
            :group-id="UNGROUPED"
            :commands="project.commands"
          />
        </div>
        <CommandList
          v-model:list="project.commands"
          :project="project"
          :class="{ flat: !hasGroups }"
          empty-text="Drop here to take it out of its group"
          @changed="commitLayout"
        />
      </div>
    </div>
  </section>
</template>
