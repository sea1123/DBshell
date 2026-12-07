import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('./web', import.meta.url))

export default defineConfig({
  root,
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': 'http://127.0.0.1:3001',
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    // 桌面版跑在 Electron 22（Chromium 108，为了兼容 Windows 7/8.1/Server 2012 R2），
    // 构建目标对齐它，避免产出旧内核解析不了的语法
    target: 'chrome108',
  },
})