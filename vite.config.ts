import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { handleApi } from './server/http.ts'

/** The browser only talks to this server, which forwards /ollama/* and answers /setup/* itself. */
function api(): Plugin {
  const use = ({ middlewares }: { middlewares: Connect.Server }) => {
    middlewares.use((req, res, next) => {
      if (!handleApi(req, res)) next()
    })
  }
  return { name: 'app-api', configureServer: use, configurePreviewServer: use }
}

export default defineConfig({
  plugins: [api(), react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  // The server reads .env itself. Vite would restart whenever the setup saves the address there.
  envDir: false,
})
