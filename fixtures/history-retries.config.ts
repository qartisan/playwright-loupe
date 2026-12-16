import { defineConfig } from '@playwright/test';
import type { LoupeReporterOptions } from '../src/config/index.js';

// A browserless suite for the retries history records (see
// test/history-retries.integration.test.ts): the project `described` has no
// retries, but its describe blocks set some; `plain` has none at all. Every
// test passes, so nothing is retried. LOUPE_FIXTURE_RULES adds a describe
// block with Playwright 1.66 retry rules (a list), which older versions
// cannot run.

const loupeOptions: LoupeReporterOptions = {
  title: 'Loupe history retries fixture',
  outputFolder: process.env['LOUPE_FIXTURE_OUTPUT'] ?? '../loupe-report-history-retries',
};

export default defineConfig({
  testDir: './history-retries',
  workers: 1,
  reporter: [['../dist/index.js', loupeOptions]],
  projects: [
    { name: 'described', testMatch: process.env['LOUPE_FIXTURE_RULES'] ? ['numbers.spec.ts', 'rules.spec.ts'] : ['numbers.spec.ts'] },
    { name: 'plain', testMatch: ['plain.spec.ts'] },
  ],
});
