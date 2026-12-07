import { defineConfig } from 'vite'
export default defineConfig({
  server: {
    proxy: Object.fromEntries(
      ['/api', '/auth', '/ready', '/live', '/docs', '/openapi.json'].map((path) => [
        path,
        'http://127.0.0.1:3000'
      ])
    )
  }
})
