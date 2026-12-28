import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    // Every test file starts with the Hungarian GUI texts active (`src/main/i18n-test-setup.ts`).
    setupFiles: ['src/main/i18n-test-setup.ts'],
    // Well above vitest's 5 s: on a busy machine tests that take under a second alone ran out of it.
    testTimeout: 30_000,
  },
})
