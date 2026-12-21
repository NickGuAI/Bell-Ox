import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Focused offline regressions: no global build, packaging, provider or service.
export default defineConfig({
  test: {
    environment: 'node', fileParallelism: false, maxWorkers: 1,
    setupFiles: ['./src/testing/unit.setup.ts'],
    include: ['src/native/archiveDelivery.test.ts', 'src/native/codexWorker.test.ts', 'src/native/claude.test.ts', 'src/native/delivery.test.ts'],
  },
  resolve: { alias: {
    '@': fileURLToPath(new URL('./src', import.meta.url)),
    // Reuse the existing HTTP fixture without building its unchanged documents.
    '../../dist/archive/documents.js': fileURLToPath(new URL('./src/archive/documents.ts', import.meta.url)),
  } },
});
