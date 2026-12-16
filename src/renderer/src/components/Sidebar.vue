<script setup lang="ts">
import { computed } from 'vue'
import { VueDraggable } from 'vue-draggable-plus'
import type { Project } from '../../../shared/types'
import { deleteProject } from '../actions'
import { allCommands, api, selectProject, state, summarize, type Summary } from '../state'
import { attempt, openMcpDialog, openProjectDialog } from '../ui'
import Icon from './Icon.vue'

const summaries = computed(() => {
  const map = new Map<string, Summary>()
  for (const project of state.config.projects) map.set(project.id, summarize(allCommands(project)))
  return map
})

/** The MCP server, shown at the bottom of the sidebar. */
const agents = computed(() => {
  const mcp = state.mcp
  if (!mcp || !mcp.enabled || mcp.state === 'off') return { tone: '', detail: 'Off' }
  if (mcp.state === 'listening') return { tone: 'running', detail: `MCP :${mcp.port}` }
  if (mcp.state === 'error') return { tone: 'crashed', detail: 'Not running' }
  return { tone: '', detail: 'Starting…' }
})

function commitOrder(): void {
  void attempt(() => api.reorderProjects(state.config.projects.map((p) => p.id)))
}

async function menu(project: Project): Promise<void> {
  selectProject(project.id)
  const running = summaries.value.get(project.id)?.running ?? 0
  const choice = await api.showMenu([
    { id: 'start', label: 'Start' },
    { id: 'stop', label: 'Stop all', enabled: running > 0 },
    { separator: true },
    { id: 'edit', label: 'Edit project…' },
    { id: 'delete', label: 'Delete project…' }
  ])
  if (choice === 'start') await attempt(() => api.startProject(project.id))
  else if (choice === 'stop') await attempt(() => api.stopProject(project.id))
  else if (choice === 'edit') openProjectDialog(project.id)
  else if (choice === 'delete') await deleteProject(project)
}
</script>

<template>
  <aside class="sidebar">
    <div class="brand">
      <Icon name="terminal" :size="16" />
      <span>Commander</span>
    </div>
    <div class="sidebar-heading">
      <span>Projects</span>
      <button class="icon-btn" title="Add a project" @click="openProjectDialog()">
        <Icon name="plus" />
      </button>
    </div>
    <VueDraggable
      v-model="state.config.projects"
      class="project-list"
      :animation="150"
      ghost-class="drag-ghost"
      @end="commitOrder"
    >
      <div
        v-for="project in state.config.projects"
        :key="project.id"
        class="project-item"
        :class="{ selected: project.id === state.selectedProjectId }"
        :title="project.path"
        @click="selectProject(project.id)"
        @contextmenu.prevent="menu(project)"
      >
        <span class="project-dot" :class="summaries.get(project.id)?.tone" />
        <span class="project-name">{{ project.name }}</span>
        <span
          v-if="summaries.get(project.id)?.running"
          class="project-count"
          :title="`${summaries.get(project.id)?.running} running`"
        >
          {{ summaries.get(project.id)?.running }}
        </span>
      </div>
    </VueDraggable>
    <div v-if="!state.config.projects.length" class="sidebar-empty">No projects yet.</div>
    <div class="sidebar-footer">
      <button type="button" class="agents-button" title="Let AI agents see and run your commands (MCP)" @click="openMcpDialog()">
        <span class="project-dot" :class="agents.tone" />
        <span class="agents-label">Agents</span>
        <span class="agents-detail">{{ agents.detail }}</span>
      </button>
    </div>
  </aside>
</template>
