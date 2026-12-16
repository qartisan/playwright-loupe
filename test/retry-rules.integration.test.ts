import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOKENS } from '../fixtures/retry-rules/conditions.js';
import { CI_PROVIDERS } from '../src/core/metadata.js';
import { isBelow } from '../src/core/support.js';
import { ATTEMPT_CODES, OUTCOME_CODES, type HistoryRunFile } from '../src/schema/history-v1.js';
import type { LoupeReport } from '../src/schema/v1.js';
import { REPORT_WRITTEN, assertBuilt, playwright, readCapture, readReport } from './helpers/fixtures.js';

/**
 * Playwright 1.66 retry rules (`retries` as a list of `{ count, condition }`)
 * and `retryStrategy`, on a real run of fixtures/retry-rules.config.ts, once
 * with `immediate` (the default) and once with `deferred`: a rule's condition
 * never reaches anything Loupe writes, and deferred retries give the same
 * attempts. Skipped below 1.66, which has no rules.
 */
const CONFIG = 'fixtures/retry-rules.config.ts';
const { version } = createRequire(import.meta.url)('@playwright/test/package.json') as { version: string };
const RULES = !isBelow(version, '1.66');
const STRATEGIES = ['immediate', 'deferred'] as const;
type Strategy = (typeof STRATEGIES)[number];

/** A local run, whatever machine runs the test. */
const LOCAL: Record<string, string> = {
  ...Object.fromEntries(['CI', ...CI_PROVIDERS.map(([, variable]) => variable)].map((variable) => [variable, ''])),
  PWTEST_WATCH: '',
  LOUPE_ENV: '',
  LOUPE_EXCLUDE: '',
  LOUPE_GIT_LOCAL: '0',
};

/** Attempts per test, as the rules give them: config rules 1, or 2 when matched; project rules 0, or 1; the block's rule 1 when matched, else 0. */
const ATTEMPTS = {
  'config rules › fails, matched': 'FFF',
  'config rules › fails, not matched': 'FF',
  'config rules › flaky, matched': 'FFP',
  'config rules › passes': 'P',
  'config rules › block rules › fails, matched': 'FF',
  'config rules › block rules › fails, not matched': 'F',
  'project rules › fails, matched': 'FF',
  'project rules › fails, not matched': 'F',
  'project rules › flaky, matched': 'FF',
  'project rules › passes': 'P',
  'project rules › block rules › fails, matched': 'FF',
  'project rules › block rules › fails, not matched': 'F',
};

interface Run {
  report: LoupeReport;
  runFile: HistoryRunFile;
  /** Everything Loupe wrote: the report folder, the history folder (run files unzipped) and its terminal output. */
  written: Array<[name: string, text: string]>;
}

const runs = {} as Record<Strategy, Run>;
let workDir: string;

const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
const text = (file: string): string => (file.endsWith('.gz') ? gunzipSync(readFileSync(file)) : readFileSync(file)).toString('utf8');
const key = (test: LoupeReport['tests'][number]): string => [test.project, ...test.suitePath, test.title].join(' › ');
const attempts = (report: LoupeReport): Record<string, string> => Object.fromEntries(report.tests.map((test) => [key(test), test.attempts.map((attempt) => ATTEMPT_CODES[attempt.status]).join('')]));

describe.runIf(RULES)(`Playwright 1.66 retry rules and strategies${RULES ? '' : ` (skipped: Playwright ${version} has no retry rules)`}`, () => {
  beforeAll(() => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-retry-rules-'));
    for (const strategy of STRATEGIES) {
      const dir = path.join(workDir, strategy);
      const [output, history, capture] = ['report', 'history', 'loupe-output.txt'].map((name) => path.join(dir, name)) as [string, string, string];
      const result = playwright(['test', '--config', CONFIG, '--output', path.join(dir, 'results')], {
        ...LOCAL,
        LOUPE_HISTORY: 'on',
        LOUPE_HISTORY_DIR: history,
        LOUPE_FIXTURE_OUTPUT: output,
        LOUPE_FIXTURE_STRATEGY: strategy,
        LOUPE_FIXTURE_CAPTURE: capture,
      });
      // loupe-capture.ts makes the folder: no run creates it before. Read first, as its failure explains the others.
      const loupeOutput = readCapture(capture, result.output);
      // Its failures are intentional.
      expect(result.status, result.output).toBe(1);
      const report = readReport(output, result.output);
      const [runFile] = filesUnder(path.join(history, 'runs'));
      runs[strategy] = {
        report,
        runFile: JSON.parse(text(runFile as string)) as HistoryRunFile,
        written: [...[...filesUnder(output), ...filesUnder(history)].map((file): [string, string] => [path.relative(dir, file), text(file)]), ['loupe-output.txt', loupeOutput]],
      };
    }
  }, 120_000);

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('write no condition of a rule: not in the report, the run file or Loupe output', () => {
    for (const strategy of STRATEGIES) {
      const { written } = runs[strategy];
      // The search reads every place: the failures' messages are in the report, the run file and the HTML.
      for (const place of ['report/report.json', 'report/index.html', 'history/runs/']) {
        expect(written.some(([name, content]) => name.startsWith(place) && content.includes('RULEMATCH')), place).toBe(true);
      }
      // Positive control of the capture: Loupe's end message.
      expect(written.find(([name]) => name === 'loupe-output.txt')?.[1]).toContain(REPORT_WRITTEN);
      for (const [name, content] of written) {
        for (const token of Object.values(TOKENS)) expect(content.includes(token), `${token} in ${strategy}/${name}`).toBe(false);
      }
    }
  });

  it('give each test the attempts its rules allow, the same under deferred as under immediate', () => {
    expect(attempts(runs.immediate.report)).toEqual(ATTEMPTS);
    expect(attempts(runs.deferred.report)).toEqual(ATTEMPTS);
    for (const strategy of STRATEGIES) {
      for (const test of runs[strategy].report.tests) {
        expect(test.attempts.map((attempt) => attempt.index), key(test)).toEqual(test.attempts.map((_, index) => index));
        const starts = test.attempts.map((attempt) => Date.parse(attempt.startedAt));
        expect(starts, key(test)).toEqual([...starts].sort((a, b) => a - b));
      }
    }
  });

  it('run the retries of deferred after every first attempt (one worker), not those of immediate', () => {
    const retriesAfterFirsts = (report: LoupeReport): boolean => {
      const all = report.tests.flatMap((test) => test.attempts);
      const lastFirstEnd = Math.max(...all.filter((attempt) => attempt.index === 0).map((attempt) => Date.parse(attempt.startedAt) + attempt.durationMs));
      return all.filter((attempt) => attempt.index > 0).every((attempt) => Date.parse(attempt.startedAt) >= lastFirstEnd);
    };
    expect(retriesAfterFirsts(runs.deferred.report)).toBe(true);
    expect(retriesAfterFirsts(runs.immediate.report)).toBe(false);
  });

  it('record the same attempts in history, with the largest count of each project', () => {
    for (const strategy of STRATEGIES) {
      const { report, runFile } = runs[strategy];
      const recorded = Object.fromEntries(runFile.tests.map((test) => [test.t.filter((_, index) => index !== 1).join(' › '), [test.o, test.a ?? 'P']]));
      expect(recorded).toEqual(Object.fromEntries(report.tests.map((test) => [key(test), [OUTCOME_CODES[test.outcome], attempts(report)[key(test)]]])));
      expect(runFile.run.projects).toEqual([
        { name: 'config rules', retries: 2 },
        { name: 'project rules', retries: 1 },
      ]);
    }
  });
});
