// Menus and multi-step actions shared by several components.
import type { CommandDef, Group, MenuItemSpec, Project } from '../../shared/types'
import { allCommands, api, groupOf, isActive, runInfo, selectCommand } from './state'
import { attempt, confirm, openCommandDialog, openProjectDialog, prompt, toast } from './ui'

export async function addGroup(project: Project): Promise<void> {
  const name = await prompt({
    title: 'New group',
    label: 'Group name',
    placeholder: 'e.g. Queue workers',
    confirmLabel: 'Add group'
  })
  if (name) await attempt(() => api.createGroup(project.id, name))
}

export async function renameGroup(project: Project, group: Group): Promise<void> {
  const name = await prompt({ title: 'Rename group', label: 'Group name', value: group.name, confirmLabel: 'Rename' })
  if (name && name !== group.name) await attempt(() => api.renameGroup(project.id, group.id, name))
}

export async function deleteGroup(project: Project, group: Group): Promise<void> {
  const moved = group.commands.length
  await attempt(() => api.deleteGroup(project.id, group.id))
  if (moved) toast(`Deleted "${group.name}". Its ${moved === 1 ? 'command' : `${moved} commands`} moved to Ungrouped.`)
}

export async function deleteProject(project: Project): Promise<void> {
  const count = allCommands(project).length
  const ok = await confirm({
    title: 'Delete project?',
    message:
      `"${project.name}" and its ${count === 1 ? 'command' : `${count} commands`} will be removed from Commander. ` +
      'Anything running is stopped first. The folder on disk is not touched.',
    confirmLabel: 'Delete project',
    danger: true
  })
  if (ok) await attempt(() => api.deleteProject(project.id))
}

export async function deleteCommand(project: Project, command: CommandDef): Promise<void> {
  const running = isActive(runInfo(command.id).status)
  const ok = await confirm({
    title: 'Delete command?',
    message: `"${command.name}" will be ${running ? 'stopped and ' : ''}removed from this project.`,
    confirmLabel: 'Delete',
    danger: true
  })
  if (ok) await attempt(() => api.deleteCommand(project.id, command.id))
}

export async function projectMenu(project: Project): Promise<void> {
  const choice = await api.showMenu([
    { id: 'edit', label: 'Edit project…' },
    { id: 'command', label: 'Add command…' },
    { id: 'group', label: 'Add group…' },
    { separator: true },
    { id: 'delete', label: 'Delete project…' }
  ])
  if (choice === 'edit') openProjectDialog(project.id)
  else if (choice === 'command') openCommandDialog(project.id, null, null)
  else if (choice === 'group') await addGroup(project)
  else if (choice === 'delete') await deleteProject(project)
}

export async function groupMenu(project: Project, group: Group): Promise<void> {
  const choice = await api.showMenu([
    { id: 'command', label: 'Add command…' },
    { id: 'rename', label: 'Rename…' },
    { separator: true },
    { id: 'delete', label: 'Delete group (keeps its commands)' }
  ])
  if (choice === 'command') openCommandDialog(project.id, null, group.id)
  else if (choice === 'rename') await renameGroup(project, group)
  else if (choice === 'delete') await deleteGroup(project, group)
}

export async function commandMenu(project: Project, command: CommandDef): Promise<void> {
  selectCommand(command.id)
  const info = runInfo(command.id)
  const active = isActive(info.status)
  const current = groupOf(project, command.id)
  const moveTargets: MenuItemSpec[] = [
    { id: 'move:', label: 'Ungrouped', enabled: current !== null },
    ...(project.groups.length ? [{ separator: true }] : []),
    ...project.groups.map((g) => ({ id: `move:${g.id}`, label: g.name, enabled: g.id !== current?.id }))
  ]
  const choice = await api.showMenu([
    active ? { id: 'stop', label: 'Stop', enabled: info.status !== 'stopping' } : { id: 'start', label: 'Start' },
    { id: 'restart', label: 'Restart' },
    { separator: true },
    { id: 'edit', label: 'Edit…' },
    { label: 'Move to', submenu: moveTargets },
    { id: 'clear', label: 'Clear output' },
    { separator: true },
    { id: 'delete', label: 'Delete…' }
  ])
  if (!choice) return
  if (choice.startsWith('move:')) {
    const target = choice.slice('move:'.length) || null
    await attempt(() => api.moveCommand(project.id, command.id, target))
    return
  }
  switch (choice) {
    case 'start':
      await attempt(() => api.start(command.id))
      break
    case 'stop':
      await attempt(() => api.stop(command.id))
      break
    case 'restart':
      await attempt(() => api.restart(command.id))
      break
    case 'edit':
      openCommandDialog(project.id, command.id)
      break
    case 'clear':
      await attempt(() => api.clearOutput(command.id))
      break
    case 'delete':
      await deleteCommand(project, command)
      break
  }
}
