import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_CONFIG, UNKNOWN_OPTIONS_CONFIG, assertBuilt } from './helpers/fixtures.js';
import { playwright } from './helpers/runs.js';

// `--list` builds the reporters like a real run, without running any test.

describe('config loading in a real run', () => {
  beforeAll(() => {
    assertBuilt();
  });

  it('stops the run on an invalid config, naming the key and suggesting the right one', () => {
    const result = playwright(['test', '--config', FIXTURE_CONFIG], { LOUPE_CONFIG: 'fixtures/invalid.loupe.config.ts' });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('Loupe: invalid configuration.');
    expect(result.output).toContain('invalid.loupe.config.ts: titel is not a known option. Did you mean "title"?');
    // Stopped before running any test: no test result line, no report.
    expect(result.output).not.toMatch(/\d+ passed/);
    expect(existsSync(result.report)).toBe(false);
  }, 120_000);

  it('lists with unknown inline options, as Playwright 1.65 gives them: one warning, and the report', () => {
    const result = playwright(['test', '--config', UNKNOWN_OPTIONS_CONFIG, '--list']);
    expect(result.status, result.output).toBe(0);
    const warnings = result.output.split('\n').filter((line) => line.startsWith('Loupe: reporter options'));
    expect(warnings).toEqual([
      'Loupe: reporter options: ignoring unknown options futureKey, categories.rulez (did you mean "rules"?).',
    ]);
    expect(result.readReport().tests.map((test) => test.title)).toEqual(['runs when selected']);
  }, 120_000);

  it('runs with onlyFailures outside --list: it warns that the report keeps every test', () => {
    const result = playwright(['test', '--config', UNKNOWN_OPTIONS_CONFIG]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      'Loupe: reporter options: onlyFailures is not supported by Loupe and is ignored; the report keeps every test.',
    );
    expect(result.output).toContain('Loupe: reporter options: ignoring unknown options futureKey, categories.rulez');
    expect(result.readReport().tests).toHaveLength(1);
  }, 120_000);

  it('stops the run when LOUPE_CONFIG points to a missing file', () => {
    const result = playwright(['test', '--config', FIXTURE_CONFIG, '--list'], { LOUPE_CONFIG: 'nowhere/loupe.config.ts' });
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(/LOUPE_CONFIG=nowhere\/loupe\.config\.ts: config file not found at /);
  }, 120_000);

  it('applies environment variables over the config file and inline options', () => {
    // The report folder through LOUPE_OUTPUT_FOLDER, which overrides the config's.
    const result = playwright(['test', '--config', FIXTURE_CONFIG, '--list'], { LOUPE_TITLE: 'Title from the environment', LOUPE_ENV: 'env-name' }, { reportVariable: 'LOUPE_OUTPUT_FOLDER' });
    expect(result.readReport().run.environment.name).toBe('env-name');
    const html = readFileSync(path.join(result.report, 'index.html'), 'utf8');
    expect(html).toContain('{"title":"Title from the environment","theme":"dark","screenshots":{"defaultView":"slider"},"aiPrompt":{"includeStack":true},"traceViewer":null}');
  }, 120_000);
});
