<script setup lang="ts">
export type IconName =
  | 'play'
  | 'stop'
  | 'restart'
  | 'plus'
  | 'more'
  | 'grip'
  | 'chevron-right'
  | 'chevron-down'
  | 'edit'
  | 'eraser'
  | 'folder'
  | 'terminal'

withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 14 })

// Static, hand-written markup (never user input), so v-html is safe here.
const ICONS: Record<IconName, string> = {
  play: '<path d="M5 3.3v9.4c0 .4.45.65.8.43l7.3-4.7a.5.5 0 0 0 0-.86L5.8 2.87A.5.5 0 0 0 5 3.3z" fill="currentColor"/>',
  stop: '<rect x="3.75" y="3.75" width="8.5" height="8.5" rx="1.5" fill="currentColor"/>',
  restart:
    '<path d="M12.7 9.3A4.8 4.8 0 1 1 11.3 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
    '<path d="M12.3 2.3v3.1H9.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  plus: '<path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  more:
    '<circle cx="3.5" cy="8" r="1.25" fill="currentColor"/><circle cx="8" cy="8" r="1.25" fill="currentColor"/>' +
    '<circle cx="12.5" cy="8" r="1.25" fill="currentColor"/>',
  grip:
    '<g fill="currentColor"><circle cx="6" cy="4" r="1.05"/><circle cx="10" cy="4" r="1.05"/><circle cx="6" cy="8" r="1.05"/>' +
    '<circle cx="10" cy="8" r="1.05"/><circle cx="6" cy="12" r="1.05"/><circle cx="10" cy="12" r="1.05"/></g>',
  'chevron-right':
    '<path d="M6.2 3.8L10.4 8l-4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  'chevron-down':
    '<path d="M3.8 6.2L8 10.4l4.2-4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  edit: '<path d="M10.7 2.8l2.5 2.5-7.5 7.5-3.1.6.6-3.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  eraser:
    '<path d="M9.3 2.9l3.8 3.8-6 6H4.2L2.6 11.1a1 1 0 0 1 0-1.4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<path d="M6.2 6l3.8 3.8M7.4 12.7h5.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  folder:
    '<path d="M2.2 4.6c0-.6.4-1 1-1h3l1.4 1.5h5.2c.6 0 1 .4 1 1v5.8c0 .6-.4 1-1 1H3.2c-.6 0-1-.4-1-1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  terminal:
    '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/>' +
    '<path d="M4.6 6.2l2 1.8-2 1.8M8.2 10h3.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
}
</script>

<template>
  <svg class="icon" :width="size" :height="size" viewBox="0 0 16 16" aria-hidden="true" v-html="ICONS[name]" />
</template>
