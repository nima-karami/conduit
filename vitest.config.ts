import { realpathSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { localTestWorkers } from './tools/verification/test-workers';

// A Mac's temp folder is reached through a link (/var), and the app treats a link as one. A test that is about a link
// makes its own.
if (process.env.TMPDIR) process.env.TMPDIR = realpathSync(process.env.TMPDIR);

export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? undefined : localTestWorkers(),
    include: ['{apps,packages,tools,test}/**/*.test.{ts,tsx}'],
    environment: 'node',
    setupFiles: ['tools/verification/settle-imports.ts'],
    // Six suites (file-service-scope, git-actions-integration, git-info, hunk-patch-integration,
    // …) build scratch repos and shell out to REAL git — dozens of process spawns each. Vitest
    // runs test files in parallel, so on a loaded machine those spawns queue and a suite that
    // takes ~0.6 s alone takes >5 s, tripping the 5 s default as a timeout rather than a failed
    // assertion. This is a liveness bound, not a coverage one: no assertion budget changes.
    testTimeout: 20_000,
  },
});
