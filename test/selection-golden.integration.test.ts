import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LoupeReport } from '../src/schema/v2.js';
import { ROOT, SCOPE_CONFIG, assertBuilt, playwright, readReport } from './helpers/fixtures.js';
import { schemaErrors } from './helpers/schema.js';

/**
 * Golden selection ids: the same command gives the same id on Linux and on
 * Windows. The "History on Windows" job runs this file, and so does every
 * Linux job. Each case also records which tests Playwright ran, because a file
 * filter is a regex tested against the file's path: on Windows, does a filter
 * written with `\` select its file? Loupe keeps such a filter as written
 * (`\` reads as a regex escape, never as a separator), so its id is the same
 * everywhere. If Playwright selects the file with it, that rule must change.
 *
 * The ids were computed apart from Loupe, from the canonical form of
 * docs/schema/v2.md (Selection id), and they are the ids real runs gave.
 */
const GOLDEN = {
  slash: '7a7e1cac22fa3e78',
  backslash: 'be69c8ee980ea5ab',
  combined: '9ba2f41d70afd12d',
};

const SELECTED = ['main > runs when selected', 'setup > prepares'];

describe('golden selection ids, the same on every OS', () => {
  let workDir: string;

  function run(name: string, args: string[]): { status: number | null; report: LoupeReport; ran: string[] } {
    const outputFolder = path.join(workDir, name);
    const result = playwright(['test', '--config', SCOPE_CONFIG, '--output', path.join(workDir, `results-${name}`), ...args], {
      LOUPE_FIXTURE_OUTPUT: outputFolder,
    });
    const report = readReport(outputFolder, `Exit code ${result.status}.\n${result.output}`);
    expect(schemaErrors(report)).toEqual([]);
    const ran = report.tests.map((test) => `${test.project} > ${test.title}`).sort();
    // What this OS really ran, in the job log: the golden values follow it. Vitest 5 shows no
    // console.log of a passing test; a direct write reaches the log.
    process.stdout.write(`[selection golden] ${process.platform} ${JSON.stringify(args)}: exit ${result.status}, ran ${JSON.stringify(ran)}, files ${JSON.stringify(report.run.selection.files)}\n`);
    return { status: result.status, report, ran };
  }

  beforeAll(() => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-selection-golden-'));
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('gets every argument as written: no shell between the test and Playwright, on any OS', () => {
    // cmd.exe would read |, &, <, >, ^ and %…% itself, and split the command at | or &. A pattern no title matches.
    const pattern = 'never|&<>^%PATH%"quoted" spaced';
    const { status, report } = run('characters', ['--grep-invert', pattern]);
    expect(report.run.selection.grepInvert, `exit ${status}`).toEqual([{ source: pattern, flags: 'gi', from: 'cli' }]);
  }, 60_000);

  it('reads a filter written with / as the file, relative to the config folder', () => {
    const { status, report, ran } = run('slash', ['fixtures/scope/plain.spec.ts']);
    expect({ status, ran }).toEqual({ status: 0, ran: SELECTED });
    expect(report.run.selection.files).toEqual(['scope/plain.spec.ts']);
    expect(report.run.selection.id).toBe(GOLDEN.slash);
  }, 60_000);

  it('gives the absolute path of the file, written with /, the same id', () => {
    const absolute = path.join(ROOT, 'fixtures', 'scope', 'plain.spec.ts').replaceAll('\\', '/');
    const { status, report, ran } = run('absolute', [absolute]);
    expect({ status, ran }).toEqual({ status: 0, ran: SELECTED });
    expect(report.run.selection.files).toEqual(['scope/plain.spec.ts']);
    expect(report.run.selection.id).toBe(GOLDEN.slash);
  }, 60_000);

  it('keeps a filter written with \\ as written: it selects no test, on Linux and on Windows', () => {
    const { status, report, ran } = run('backslash', ['fixtures\\scope\\plain.spec.ts']);
    // "No tests found": Playwright fails the run, and Loupe still writes its report.
    expect({ status, ran }).toEqual({ status: 1, ran: [] });
    expect(report.run.selection.files).toEqual(['fixtures\\scope\\plain.spec.ts']);
    expect(report.run.selection.id).toBe(GOLDEN.backslash);
  }, 60_000);

  it('gives a project, a grep and a file filter the same id everywhere', () => {
    const { status, report, ran } = run('combined', ['fixtures/scope/setup.setup.ts', '--project', 'setup', '--grep', 'prepares']);
    expect({ status, ran }).toEqual({ status: 0, ran: ['setup > prepares'] });
    expect(report.run.selection).toMatchObject({ projects: ['setup'], files: ['scope/setup.setup.ts'], grep: [{ source: 'prepares', flags: 'gi', from: 'cli' }] });
    expect(report.run.selection.id).toBe(GOLDEN.combined);
  }, 60_000);
});
