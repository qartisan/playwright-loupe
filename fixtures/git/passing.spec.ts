import { writeFileSync } from 'node:fs';
import { test } from '@playwright/test';

test('passes', () => {
  // A file the test writes during the run, outside any output folder (test/git.integration.test.ts):
  // it must never make the run's tree dirty.
  const file = process.env['LOUPE_FIXTURE_WRITE_FILE'];
  if (file) writeFileSync(file, 'written by a test\n');
});
