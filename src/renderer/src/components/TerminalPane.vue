<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import type { OutputEvent } from '../../../shared/types'
import { commandFolder, describeRun } from '../format'
import { api, currentCommand, currentProject, isActive, now, runInfo, state } from '../state'
import { attempt, openCommandDialog } from '../ui'
import Icon from './Icon.vue'
import StatusDot from './StatusDot.vue'

const host = ref<HTMLDivElement | null>(null)

const command = computed(() => currentCommand.value)
const info = computed(() => (command.value ? runInfo(command.value.id) : null))
const active = computed(() => (info.value ? isActive(info.value.status) : false))
const statusText = computed(() => (info.value ? describeRun(info.value, now.value) : ''))
const folder = computed(() =>
  command.value && currentProject.value
    ? commandFolder(currentProject.value, command.value.workingDir, state.platform)
    : ''
)

let term: Terminal | null = null
let fit: FitAddon | null = null

// One visible terminal shows one command at a time. Switching replays that command's
// saved output, then appends live output from where the snapshot ended.
let activeId: string | null = null
let attachingId: string | null = null
let queued: OutputEvent[] = []
let lastEnd = 0
let attachToken = 0

async function attach(commandId: string | null): Promise<void> {
  const token = ++attachToken
  activeId = null
  attachingId = commandId
  queued = []
  term?.reset()
  const snapshot = await api.attach(commandId)
  if (token !== attachToken || !term) return
  if (snapshot.data) term.write(snapshot.data)
  lastEnd = snapshot.end
  activeId = commandId
  attachingId = null
  const pending = queued
  queued = []
  for (const event of pending) applyOutput(event)
}

function onOutput(event: OutputEvent): void {
  if (event.id === activeId) applyOutput(event)
  else if (event.id === attachingId) queued.push(event)
}

/** Writes only the part of an event that the terminal hasn't shown yet. */
function applyOutput(event: OutputEvent): void {
  if (!term || event.end <= lastEnd) return
  const start = event.end - event.data.length
  term.write(start < lastEnd ? event.data.slice(lastEnd - start) : event.data)
  lastEnd = event.end
}

function onCleared(commandId: string, end: number): void {
  if (commandId !== activeId || !term) return
  term.clear()
  lastEnd = end
}

// ---- sizing: all commands share this pane's size

let fitTimer = 0
let resizeTimer = 0

function scheduleFit(): void {
  window.clearTimeout(fitTimer)
  fitTimer = window.setTimeout(fitNow, 50)
}

function fitNow(): void {
  if (!term || !fit || !host.value || host.value.clientWidth < 20 || host.value.clientHeight < 20) return
  try {
    fit.fit()
  } catch {
    return
  }
  // Resizing a pseudo-terminal makes it redraw, so wait until the pane settles.
  window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => term && api.resize(term.cols, term.rows), 200)
}

// ---- clipboard

async function copySelection(): Promise<void> {
  if (!term?.hasSelection()) return
  await api.clipboardWrite(term.getSelection())
  term.clearSelection()
}

async function paste(): Promise<void> {
  const text = await api.clipboardRead()
  if (text && activeId && term) term.paste(text)
}

function handleKey(event: KeyboardEvent): boolean {
  if (event.type !== 'keydown' || !term) return true
  // macOS (never tested): Cmd+C / Cmd+V should come from the Edit menu and Cmd+A from xterm itself, and Ctrl+C reach the command.
  if (state.platform === 'darwin') return true
  const key = event.key.toLowerCase()
  // Ctrl+C copies when text is selected, otherwise it goes to the command as usual.
  if (event.ctrlKey && !event.altKey && key === 'c' && (event.shiftKey || term.hasSelection())) {
    event.preventDefault()
    void copySelection()
    return false
  }
  if (event.ctrlKey && !event.altKey && key === 'v') {
    event.preventDefault()
    void paste()
    return false
  }
  return true
}

async function onContextMenu(event: MouseEvent): Promise<void> {
  event.preventDefault()
  if (!term) return
  const choice = await api.showMenu([
    { id: 'copy', label: 'Copy', enabled: term.hasSelection() },
    { id: 'paste', label: 'Paste', enabled: Boolean(activeId) && active.value },
    { separator: true },
    { id: 'select', label: 'Select all' },
    { id: 'clear', label: 'Clear output', enabled: Boolean(activeId) }
  ])
  if (choice === 'copy') await copySelection()
  else if (choice === 'paste') await paste()
  else if (choice === 'select') term.selectAll()
  else if (choice === 'clear' && activeId) await attempt(() => api.clearOutput(activeId!))
}

// ---- lifecycle

const unsubscribers: Array<() => void> = []
let resizeObserver: ResizeObserver | null = null

onMounted(() => {
  if (!host.value) return
  term = new Terminal({
    fontFamily: '"Cascadia Mono", "Cascadia Code", "SF Mono", Menlo, Monaco, Consolas, "Courier New", monospace',
    fontSize: 13,
    lineHeight: 1.15,
    scrollback: 10000,
    cursorBlink: false,
    cursorInactiveStyle: 'none',
    // ConPTY clears the screen whenever a command starts; keep the previous run in scrollback instead.
    scrollOnEraseInDisplay: true,
    windowsPty: state.platform === 'win32' ? { backend: 'conpty', buildNumber: state.osBuild } : undefined,
    theme: {
      background: '#0b0d10',
      foreground: '#d4d8de',
      cursor: '#d4d8de',
      cursorAccent: '#0b0d10',
      selectionBackground: '#2c4a78',
      black: '#1b1f24',
      red: '#f0524f',
      green: '#4cc463',
      yellow: '#d9b24c',
      blue: '#5b8cff',
      magenta: '#c678dd',
      cyan: '#3fb8c8',
      white: '#c9ced6',
      brightBlack: '#69717d',
      brightRed: '#ff7b72',
      brightGreen: '#6fdd8b',
      brightYellow: '#f0cf6b',
      brightBlue: '#82aaff',
      brightMagenta: '#d7a2ec',
      brightCyan: '#6fd3df',
      brightWhite: '#f2f4f7'
    }
  })
  fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault()
      void api.openExternal(uri)
    })
  )
  term.open(host.value)
  term.attachCustomKeyEventHandler(handleKey)
  term.onData((data) => {
    if (activeId) api.write(activeId, data)
  })
  host.value.addEventListener('contextmenu', onContextMenu)

  unsubscribers.push(api.onOutput(onOutput), api.onOutputCleared(onCleared))
  resizeObserver = new ResizeObserver(scheduleFit)
  resizeObserver.observe(host.value)
  fitNow()
  void attach(command.value?.id ?? null)
})

watch(
  () => command.value?.id ?? null,
  (id) => {
    if (term && id !== activeId && id !== attachingId) void attach(id)
  }
)

onBeforeUnmount(() => {
  for (const unsubscribe of unsubscribers) unsubscribe()
  resizeObserver?.disconnect()
  host.value?.removeEventListener('contextmenu', onContextMenu)
  window.clearTimeout(fitTimer)
  window.clearTimeout(resizeTimer)
  term?.dispose()
  term = null
})
</script>

<template>
  <section class="terminal-pane">
    <header v-if="command && info" class="term-header">
      <div class="term-title">
        <StatusDot :status="info.status" :pending="info.restartAt !== null" />
        <span class="term-name" :title="command.name">{{ command.name }}</span>
        <span class="term-status">{{ statusText }}</span>
      </div>
      <div class="term-actions">
        <button v-if="!active" class="btn btn-primary" @click="attempt(() => api.start(command!.id))">
          <Icon name="play" :size="12" /> Start
        </button>
        <button
          v-else
          class="btn"
          :disabled="info.status === 'stopping'"
          @click="attempt(() => api.stop(command!.id))"
        >
          <Icon name="stop" :size="12" /> Stop
        </button>
        <button class="btn" @click="attempt(() => api.restart(command!.id))">
          <Icon name="restart" :size="12" /> Restart
        </button>
        <button class="btn btn-square" title="Clear output" @click="attempt(() => api.clearOutput(command!.id))">
          <Icon name="eraser" />
        </button>
        <button
          class="btn btn-square"
          title="Edit command"
          @click="currentProject && openCommandDialog(currentProject.id, command!.id)"
        >
          <Icon name="edit" />
        </button>
      </div>
      <div class="term-meta">
        <code :title="command.command">{{ command.command }}</code>
        <span class="term-folder" :title="folder"><Icon name="folder" :size="12" /> {{ folder }}</span>
      </div>
    </header>
    <div class="term-body">
      <div ref="host" class="term-host" />
      <div v-if="!command" class="term-empty">
        <Icon name="terminal" :size="28" />
        <p>{{ currentProject ? 'Select a command to see its output.' : 'Add a project to get started.' }}</p>
      </div>
    </div>
  </section>
</template>
