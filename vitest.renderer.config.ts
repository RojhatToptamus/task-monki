import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    // jsdom pages render several times slower on Windows CI runners, as the main suite's
    // storage does (vite.config.ts); a hang still fails within 15 seconds.
    testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
    setupFiles: ['src/renderer/test/setupDomTests.ts'],
    include: ['src/renderer/**/*.dom.test.{ts,tsx}'],
    minWorkers: 1,
    maxWorkers: 2
  }
});
