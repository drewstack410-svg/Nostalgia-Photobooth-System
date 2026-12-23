import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './BoothStartup.vue'
import router from './router'
import './assets/main.css'
import './assets/portrait.css'
import './assets/polaroid-theme.css'

const app = createApp(App)

app.use(createPinia())
app.use(router)

app.mount('#app')
