import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    watch: {
      ignored: [
        '**/.git/**',
        '**/backend/**',
        '**/docs/**',
        '**/dist/**',
        '**/tests/**',
        '**/*.db',
        '**/*.db-*',
        '**/*.sqlite*'
      ]
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true
      }
    }
  }
});
