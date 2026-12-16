import { defineConfig } from '@playwright/test';
import type { LoupeReporterOptions } from '../src/config/index.js';
import { CONDITIONS } from './retry-rules/conditions.js';

// A browserless suite for Playwright 1.66 retry rules and strategies (see
// test/retry-rules.integration.test.ts), which older versions cannot run.
// Rules in the config, in a project and in a describe block, each with a
// condition. Its failures are intentional. LOUPE_FIXTURE_STRATEGY sets
// `retryStrategy`. Loupe's reporter is wrapped by helpers/loupe-capture.ts,
// which copies its output to LOUPE_FIXTURE_CAPTURE. The rules and the
// strategy are cast: the types of older versions do not have them.

const loupeOptions: LoupeReporterOptions = {
  title: 'Loupe retry rules fixture',
  outputFolder: process.env['LOUPE_FIXTURE_OUTPUT'] ?? '../loupe-report-retry-rules',
};
const strategy = process.env['LOUPE_FIXTURE_STRATEGY'];

export default defineConfig({
  testDir: './retry-rules',
  fullyParallel: true,
  workers: 1,
  ...(strategy ? ({ retryStrategy: strategy } as object) : {}),
  retries: [{ count: 1 }, { count: 2, condition: CONDITIONS.config }] as never,
  reporter: [['./helpers/loupe-capture.ts', loupeOptions]],
  projects: [{ name: 'config rules' }, { name: 'project rules', retries: [{ count: 0 }, { count: 1, condition: CONDITIONS.project }] as never }],
});
