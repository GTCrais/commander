import { createApp } from 'vue'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import App from './App.vue'
import { init } from './state'

void init()
createApp(App).mount('#app')
