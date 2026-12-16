<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { AgentStatus } from '../../../../shared/types'
import { api, state } from '../../state'
import { attempt, closeDialog, toast } from '../../ui'
import Modal from './Modal.vue'

const busy = ref(false)
const copied = ref('')
const agents = ref<AgentStatus[]>([])
const agentBusy = ref(false)

const status = computed(() => state.mcp)
const header = computed(() => (status.value ? `Authorization: Bearer ${status.value.token}` : ''))

const tone = computed(() => {
  if (status.value?.state === 'listening') return 'running'
  if (status.value?.state === 'error') return 'crashed'
  if (status.value?.state === 'starting') return 'pending'
  return ''
})

const summary = computed(() => {
  const s = status.value
  if (!s || !s.enabled || s.state === 'off') return "Off. Agents can't connect."
  if (s.state === 'listening') return `On at ${s.url}`
  if (s.state === 'error') return s.error ?? 'Not running.'
  return 'Starting…'
})

const AGENT_STATE: Record<AgentStatus['state'], string> = {
  'not-found': 'Not found on this computer',
  'not-added': 'Not added',
  added: 'Added',
  outdated: 'Added with an old address or token',
  error: ''
}

const AGENT_DOT: Record<AgentStatus['state'], string> = {
  'not-found': '',
  'not-added': '',
  added: 'running',
  outdated: 'stopping',
  error: 'crashed'
}

async function loadAgents(): Promise<void> {
  const list = await attempt(() => api.agents())
  if (list) agents.value = list
}

onMounted(loadAgents)
// A new address or token makes added agents out of date.
watch(() => [status.value?.url, status.value?.token], loadAgents)

async function changeAgent(agent: AgentStatus, add: boolean): Promise<void> {
  agentBusy.value = true
  try {
    const list = await attempt(() => (add ? api.addToAgent(agent.id) : api.removeFromAgent(agent.id)))
    if (list) {
      agents.value = list
      toast(add ? `Added Commander to ${agent.name}. ${agent.reloadHint}` : `Removed Commander from ${agent.name}.`)
    }
  } finally {
    agentBusy.value = false
  }
}

async function copy(text: string, key: string): Promise<void> {
  await attempt(() => api.clipboardWrite(text))
  copied.value = key
  window.setTimeout(() => {
    if (copied.value === key) copied.value = ''
  }, 1500)
}

async function setEnabled(enabled: boolean): Promise<void> {
  busy.value = true
  try {
    const next = await attempt(() => api.setMcpEnabled(enabled))
    if (next) state.mcp = next
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal title="Connect AI agents" wide @close="closeDialog" @submit="closeDialog">
    <p class="dialog-text">
      Agents that support MCP, like Claude Code, can list your projects, groups and commands with their status and output,
      create commands, and start, stop and restart commands or whole groups.
    </p>
    <div class="mcp-status">
      <span class="status-dot" :class="tone" />
      <span class="mcp-status-text">{{ summary }}</span>
      <button v-if="status?.state === 'error'" type="button" class="btn" :disabled="busy" @click="setEnabled(true)">
        Try again
      </button>
      <button type="button" class="btn" :disabled="busy || !status" @click="setEnabled(!status?.enabled)">
        {{ status?.enabled ? 'Turn off' : 'Turn on' }}
      </button>
    </div>
    <template v-if="status?.enabled">
      <div class="field">
        <span>Agents on this computer</span>
        <div class="agent-list">
          <div v-for="agent in agents" :key="agent.id" class="agent-row" :title="agent.file">
            <span class="status-dot" :class="AGENT_DOT[agent.state]" />
            <span class="agent-name">{{ agent.name }}</span>
            <span class="agent-state" :class="agent.state">{{ agent.error ?? AGENT_STATE[agent.state] }}</span>
            <button
              v-if="agent.state === 'not-added' || agent.state === 'outdated'"
              type="button"
              class="btn"
              :disabled="agentBusy"
              @click="changeAgent(agent, true)"
            >
              {{ agent.state === 'outdated' ? 'Update' : 'Add' }}
            </button>
            <button
              v-if="agent.state === 'added' || agent.state === 'outdated'"
              type="button"
              class="btn"
              :disabled="agentBusy"
              @click="changeAgent(agent, false)"
            >
              Remove
            </button>
          </div>
        </div>
        <small class="hint">
          Commander adds itself to each agent's own MCP settings and changes nothing else there. Agents load it when they
          start.
        </small>
      </div>
      <div class="field">
        <span>Other agents</span>
        <div class="snippet">
          <code>{{ status.url }}</code>
          <button type="button" class="btn" @click="copy(status.url, 'url')">{{ copied === 'url' ? 'Copied' : 'Copy' }}</button>
        </div>
        <div class="snippet">
          <code>{{ header }}</code>
          <button type="button" class="btn" @click="copy(header, 'header')">{{ copied === 'header' ? 'Copied' : 'Copy' }}</button>
        </div>
        <small class="hint">Add Commander as an HTTP (streamable) MCP server at this address, sending this header.</small>
      </div>
      <p class="hint">
        The token lets an agent run commands on this computer, so keep it private. The port and token are saved in
        <code>{{ status.settingsFile }}</code>.
      </p>
    </template>
    <template #actions>
      <button type="submit" class="btn btn-primary">Done</button>
    </template>
  </Modal>
</template>
