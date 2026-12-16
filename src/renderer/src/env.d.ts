/// <reference types="vite/client" />
import type { CommanderApi } from '../../shared/types'

declare global {
  interface Window {
    api: CommanderApi
  }
}

export {}
