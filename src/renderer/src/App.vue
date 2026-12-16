<script setup lang="ts">
import { computed, ref } from 'vue'
import ConfirmDialogView from './components/dialogs/ConfirmDialog.vue'
import CommandDialog from './components/dialogs/CommandDialog.vue'
import McpDialog from './components/dialogs/McpDialog.vue'
import ProjectDialog from './components/dialogs/ProjectDialog.vue'
import PromptDialogView from './components/dialogs/PromptDialog.vue'
import Icon from './components/Icon.vue'
import ProjectPanel from './components/ProjectPanel.vue'
import Sidebar from './components/Sidebar.vue'
import TerminalPane from './components/TerminalPane.vue'
import Toasts from './components/Toasts.vue'
import { currentProject, state } from './state'
import { openProjectDialog, ui } from './ui'

const projectDialog = computed(() => (ui.dialog?.kind === 'project' ? ui.dialog : null))
const commandDialog = computed(() => (ui.dialog?.kind === 'command' ? ui.dialog : null))
const promptDialog = computed(() => (ui.dialog?.kind === 'prompt' ? ui.dialog : null))
const confirmDialog = computed(() => (ui.dialog?.kind === 'confirm' ? ui.dialog : null))
const mcpDialog = computed(() => ui.dialog?.kind === 'mcp')

// The project panel's width can be dragged and is remembered.
const WIDTH_KEY = 'commander.panelWidth'
const panelWidth = ref(clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 380))

function clampWidth(width: number): number {
  return Math.min(680, Math.max(280, Math.round(width)))
}

function startResize(event: MouseEvent): void {
  const startX = event.clientX
  const startWidth = panelWidth.value
  const move = (e: MouseEvent): void => {
    panelWidth.value = clampWidth(startWidth + e.clientX - startX)
  }
  const up = (): void => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    document.body.classList.remove('resizing')
    localStorage.setItem(WIDTH_KEY, String(panelWidth.value))
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
  document.body.classList.add('resizing')
}
</script>

<template>
  <div v-if="state.ready" class="app" :style="{ '--panel-width': `${panelWidth}px` }">
    <Sidebar />
    <ProjectPanel v-if="currentProject" :key="currentProject.id" :project="currentProject" />
    <section v-else class="project-panel">
      <div class="empty">
        <h2>No project selected</h2>
        <p>A project is a folder plus the commands you run in it.</p>
        <button class="btn btn-primary" @click="openProjectDialog()"><Icon name="plus" :size="12" /> Add a project</button>
      </div>
    </section>
    <div class="splitter" title="Drag to resize" @mousedown.prevent="startResize" />
    <TerminalPane />

    <ProjectDialog v-if="projectDialog" :project-id="projectDialog.projectId" />
    <CommandDialog
      v-if="commandDialog"
      :project-id="commandDialog.projectId"
      :command-id="commandDialog.commandId"
      :group-id="commandDialog.groupId"
    />
    <PromptDialogView v-if="promptDialog" :dialog="promptDialog" />
    <ConfirmDialogView v-if="confirmDialog" :dialog="confirmDialog" />
    <McpDialog v-if="mcpDialog" />
    <Toasts />
  </div>
</template>
