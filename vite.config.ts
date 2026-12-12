import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  clearScreen: false,
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/highlight.js/')) return 'highlight'
          if (id.includes('/katex/')) return 'math'
          if (id.includes('/@codemirror/')) return 'editor'
        }
      }
    },
    chunkSizeWarningLimit: 1200
  }
})
