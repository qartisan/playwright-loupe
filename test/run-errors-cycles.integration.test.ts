import { beforeAll, describe, expect, it } from 'vitest';
import type { LoupeReport } from '../src/schema/v2.js';
import { LOAD_ERROR_CONFIG, assertBuilt } from './helpers/fixtures.js';
import { withTestServer } from './helpers/runs.js';

const CYCLES = 3;

/**
 * The VS Code extension, UI mode and watch mode run every cycle through one
 * long-lived `test-server`. Loupe keeps run state (run errors, run id) on the
 * reporter instance and never resets it in `onBegin`: this is correct only
 * because Playwright creates new config reporters for every `runTests`
 * (checked in 1.52, 1.58, 1.64 and 1.65). This guard fails if a Playwright
 * version starts reusing one reporter across cycles, so that a cycle's report
 * would carry the run errors of the cycles before it. History relies on the
 * same assumption: one reporter, one run file.
 */
describe('test-server cycles: each report holds only its own run', () => {
  const reports: LoupeReport[] = [];

  beforeAll(async () => {
    assertBuilt();
    await withTestServer(LOAD_ERROR_CONFIG, {}, async (server) => {
      // Each cycle rewrites the server's report folder: read before the next one.
      for (let cycle = 1; cycle <= CYCLES; cycle++) reports.push((await server.runTests()).readReport());
    });
  }, 120_000);

  it(`runs ${CYCLES} cycles, each with a new run id`, () => {
    expect(reports).toHaveLength(CYCLES);
    expect(new Set(reports.map((report) => report.run.id)).size).toBe(CYCLES);
  });

  it('every cycle reports the load error once, not the errors of the cycles before', () => {
    const messages = reports.map((report) => report.run.errors.map((error) => error.message));
    expect(messages[0]).toHaveLength(1);
    expect(messages[0]?.[0]).toMatch(/^Error: Cannot find module '.*missing-helper\.js'/);
    for (const cycle of messages.slice(1)) expect(cycle).toEqual(messages[0]);
  });
});
