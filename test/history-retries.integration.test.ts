import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CI_PROVIDERS } from '../src/core/metadata.js';
import { isBelow } from '../src/core/support.js';
import type { EmbeddedHistory, HistoryRunFile } from '../src/schema/history-v1.js';
import type { LoupeReport } from '../src/schema/v2.js';
import { analyzeHistory } from '../src/shared/history.js';
import { assertBuilt, playwright, readReport } from './helpers/fixtures.js';
import { readRunFile } from './helpers/history.js';

/**
 * The retries history records for a project: the largest of
 * `FullProject.retries` and its tests' `retries` at the start of the run, so a
 * describe block that sets retries counts. `report.json` keeps
 * `FullProject.retries`. Retry rules (a list) need Playwright 1.66.
 */
const CONFIG = 'fixtures/history-retries.config.ts';
const { version } = createRequire(import.meta.url)('@playwright/test/package.json') as { version: string };
const RULES = !isBelow(version, '1.66');

/** A local run, whatever machine runs the test: same stream, a new run id each time. */
const LOCAL: Record<string, string> = {
  ...Object.fromEntries(['CI', ...CI_PROVIDERS.map(([, variable]) => variable)].map((variable) => [variable, ''])),
  PWTEST_WATCH: '',
  LOUPE_ENV: '',
  LOUPE_EXCLUDE: '',
  LOUPE_GIT_LOCAL: '0',
};

let workDir: string;

beforeAll(() => {
  assertBuilt();
  workDir = mkdtempSync(path.join(tmpdir(), 'loupe-history-retries-'));
});

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

/** Runs the fixture twice in a new history folder: the second report embeds the first run. */
function twoRuns(name: string, env: Record<string, string> = {}): { file: HistoryRunFile; report: LoupeReport; block: EmbeddedHistory } {
  const history = path.join(workDir, name, 'loupe-history');
  const reports: LoupeReport[] = [];
  let html = '';
  for (const run of ['first', 'second']) {
    const output = path.join(workDir, name, run);
    const result = playwright(['test', '--config', CONFIG, '--output', path.join(workDir, name, `results-${run}`)], {
      ...LOCAL,
      ...env,
      LOUPE_HISTORY: 'on',
      LOUPE_HISTORY_DIR: history,
      LOUPE_FIXTURE_OUTPUT: output,
    });
    expect(result.status, result.output).toBe(0);
    reports.push(readReport(output, result.output));
    html = readFileSync(path.join(output, 'index.html'), 'utf8');
  }
  const first = readdirSync(path.join(history, 'runs')).sort()[0] as string;
  const file = JSON.parse(readRunFile(path.join(history, 'runs', first))) as HistoryRunFile;
  const text = /<script id="loupe-history" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1];
  return { file, report: reports[1] as LoupeReport, block: JSON.parse(text ?? 'null') as EmbeddedHistory };
}

const retriesOf = (projects: ReadonlyArray<{ name: string; retries: number }>) => Object.fromEntries(projects.map(({ name, retries }) => [name, retries]));

describe('the retries of a project set in describe blocks', () => {
  it('are recorded and embedded, while report.json keeps the project retries', () => {
    const { file, report, block } = twoRuns('numbers');
    expect(retriesOf(report.projects)).toEqual({ described: 0, plain: 0 });
    expect(retriesOf(file.run.projects)).toEqual({ described: 2, plain: 0 });
    expect(Object.fromEntries(block.runs[0]?.projects ?? [])).toEqual({ described: 2, plain: 0 });
    // No test was retried: only the run file tells that `described` has retries.
    const noRetries = analyzeHistory(block, report).tests.map((test, index) => [report.tests[index]?.project, test.noRetries]);
    expect(noRetries).toEqual([
      ['described', false],
      ['plain', true],
    ]);
  }, 120_000);

  const rulesTitle = `count the largest count of Playwright 1.66 retry rules, read at the start of the run${RULES ? '' : ` (skipped: Playwright ${version} has no retry rules)`}`;
  it.runIf(RULES)(rulesTitle, () => {
    const { file, report } = twoRuns('rules', { LOUPE_FIXTURE_RULES: '1' });
    expect(retriesOf(report.projects)).toEqual({ described: 0, plain: 0 });
    expect(retriesOf(file.run.projects)).toEqual({ described: 3, plain: 0 });
  }, 120_000);
});
