// Dialogs and toasts.
import { reactive } from 'vue'

export interface PromptDialog {
  kind: 'prompt'
  title: string
  label: string
  value: string
  placeholder: string
  confirmLabel: string
  resolve: (value: string | null) => void
}

export interface ConfirmDialog {
  kind: 'confirm'
  title: string
  message: string
  confirmLabel: string
  danger: boolean
  resolve: (ok: boolean) => void
}

export type DialogState =
  | { kind: 'project'; projectId: string | null }
  | { kind: 'command'; projectId: string; commandId: string | null; groupId: string | null }
  | { kind: 'mcp' }
  | PromptDialog
  | ConfirmDialog

export interface Toast {
  id: number
  message: string
  tone: 'info' | 'error'
}

export const ui = reactive({
  dialog: null as DialogState | null,
  toasts: [] as Toast[]
})

export function openProjectDialog(projectId: string | null = null): void {
  ui.dialog = { kind: 'project', projectId }
}

export function openCommandDialog(projectId: string, commandId: string | null, groupId: string | null = null): void {
  ui.dialog = { kind: 'command', projectId, commandId, groupId }
}

export function openMcpDialog(): void {
  ui.dialog = { kind: 'mcp' }
}

export function closeDialog(): void {
  ui.dialog = null
}

export function prompt(options: {
  title: string
  label: string
  value?: string
  placeholder?: string
  confirmLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    ui.dialog = {
      kind: 'prompt',
      title: options.title,
      label: options.label,
      value: options.value ?? '',
      placeholder: options.placeholder ?? '',
      confirmLabel: options.confirmLabel ?? 'Save',
      resolve: (value) => {
        ui.dialog = null
        resolve(value)
      }
    }
  })
}

export function confirm(options: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => {
    ui.dialog = {
      kind: 'confirm',
      title: options.title,
      message: options.message,
      confirmLabel: options.confirmLabel,
      danger: options.danger ?? false,
      resolve: (ok) => {
        ui.dialog = null
        resolve(ok)
      }
    }
  })
}

let nextToastId = 1

export function toast(message: string, tone: Toast['tone'] = 'info'): void {
  const id = nextToastId++
  ui.toasts.push({ id, message, tone })
  window.setTimeout(() => dismissToast(id), tone === 'error' ? 8000 : 4000)
}

export function dismissToast(id: number): void {
  const index = ui.toasts.findIndex((t) => t.id === id)
  if (index >= 0) ui.toasts.splice(index, 1)
}

/** Error text without Electron's "Error invoking remote method" prefix. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

/** Runs an action and shows a failure as a toast instead of throwing. */
export async function attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch (err) {
    toast(errorMessage(err), 'error')
    return undefined
  }
}
