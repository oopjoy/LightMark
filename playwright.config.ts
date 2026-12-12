import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  timeout: 30000,
  workers: 1,
  expect: { timeout: 4500 },
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:14875',
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    viewport: { width: 1320, height: 830 },
    screenshot: 'only-on-failure'
  },
  webServer: {
    command: 'npm run dev -- --port 14875',
    port: 14875,
    reuseExistingServer: false,
    timeout: 15000
  }
})
