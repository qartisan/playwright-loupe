import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPE_CONFIG, assertBuilt } from './helpers/fixtures.js';
import { freshFolder, playwright } from './helpers/runs.js';

/**
 * The guard of test/helpers/runs.ts, which every test that runs Playwright goes through: two runs never share a
 * folder unless the test names it, and no run reads a report an earlier run left. `--list` runs: they build the
 * reporters, Loupe writes its report, and no test runs.
 */
describe('fixture runs, hermetic by construction', () => {
  const list = (env: Record<string, string> = {}, options = {}) => playwright(['test', '--config', SCOPE_CONFIG, '--list'], env, options);
  /** Stops the run before any report: Loupe refuses a config file that does not exist. */
  const NO_REPORT = { LOUPE_CONFIG: 'nowhere/loupe.config.ts' };

  beforeAll(() => {
    assertBuilt();
  });

  it('gives each run its own report folder and output folder, none there before the run', () => {
    const [first, second] = [list(), list()];
    expect(first.report).not.toBe(second.report);
    expect(first.results).not.toBe(second.results);
    expect([first.readReport().tests.length, second.readReport().tests.length]).toEqual([4, 4]);
    // A folder that does not exist yet: a run that writes nothing leaves nothing to read.
    expect(existsSync(freshFolder('report'))).toBe(false);
  }, 60_000);

  it('never reads the report an earlier run left in a folder they share', () => {
    const report = freshFolder('report');
    expect(list({}, { report }).readReport().tests).toHaveLength(4);
    const failed = list(NO_REPORT, { report });
    expect(failed.status).not.toBe(0);
    expect(() => failed.readReport()).toThrow(/^No report produced\./);
  }, 60_000);

  it('refuses a folder set any other way than its options', () => {
    expect(() => playwright(['test', '--config', SCOPE_CONFIG, '--output', 'elsewhere'])).toThrow(/--output/);
    expect(() => playwright(['test', '--config', SCOPE_CONFIG, '--output=elsewhere'])).toThrow(/--output/);
    for (const name of ['LOUPE_FIXTURE_OUTPUT', 'LOUPE_OUTPUT_FOLDER', 'LOUPE_FIXTURE_RESULTS']) {
      expect(() => playwright(['test', '--config', SCOPE_CONFIG], { [name]: 'elsewhere' }), name).toThrow(name);
    }
  });
});
