import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Every test file starts with the Hungarian GUI texts active (`src/main/i18n-test-setup.ts`).
  test: { include: ['src/**/*.test.{ts,tsx}'], setupFiles: ['src/main/i18n-test-setup.ts'] },
})
