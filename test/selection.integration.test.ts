import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UNREADABLE_SELECTION_WARNING, selectionId } from '../src/core/selection.js';
import { isBelow } from '../src/core/support.js';
import type { LoupeReport, Selection } from '../src/schema/v2.js';
import { ROOT, SCOPE_CONFIG, assertBuilt, playwright, readReport } from './helpers/fixtures.js';
import { schemaErrors } from './helpers/schema.js';

const { version } = createRequire(import.meta.url)('@playwright/test/package.json') as { version: string };
/** `-gv` is `--grep-invert` on Playwright 1.52 and 1.53, `-g v` from 1.54. */
const GV_IS_GREP_INVERT = isBelow(version, '1.54');

const PLAIN = 'fixtures/scope/plain.spec.ts';
const SETUP = 'fixtures/scope/setup.setup.ts';
const SELECTED = ['main > runs when selected', 'setup > prepares'];

/**
 * `run.selection` from real Playwright runs of fixtures/scope.config.ts (a
 * test.only in focused.spec.ts, `main` depending on `setup`), on every
 * Playwright version of CI. The golden ids, checked on Windows too, are in
 * selection-golden.integration.test.ts.
 */
describe('the selection of a real Playwright run', () => {
  let workDir: string;

  interface Run {
    report: LoupeReport;
    selection: Selection;
    ran: string[];
    output: string;
  }

  function run(name: string, args: string[], env: Record<string, string> = {}): Run {
    const outputFolder = path.join(workDir, name);
    const result = playwright(['test', '--config', SCOPE_CONFIG, '--output', path.join(workDir, `results-${name}`), ...args], {
      LOUPE_FIXTURE_OUTPUT: outputFolder,
      ...env,
    });
    const report = readReport(outputFolder, `Exit code ${result.status}.\n${result.output}`);
    expect(result.status, result.output).toBe(0);
    expect(schemaErrors(report)).toEqual([]);
    // The id is that of what the report holds: computed on the recorded form.
    expect(report.run.selection.id).toBe(selectionId(report.run.selection));
    return { report, selection: report.run.selection, ran: report.tests.map((test) => `${test.project} > ${test.title}`).sort(), output: result.output };
  }

  beforeAll(() => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-selection-'));
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('records a plain run: every default project, the config name, never compared because of its test.only', () => {
    const { selection, output } = run('plain', []);
    expect(selection).toMatchObject({ source: 'command', projects: null, files: [], grep: [], config: 'scope.config.ts', notComparable: ['only'] });
    expect(selection.id).toMatch(/^[0-9a-f]{16}$/);
    expect(output).not.toContain(UNREADABLE_SELECTION_WARNING);
  }, 60_000);

  it('gives one id to the same selection written in another order, with a relative or an absolute path', () => {
    const first = run('order-1', [SETUP, '--project', 'setup', '--grep', 'prepares']);
    const absolute = path.join(ROOT, ...SETUP.split('/')).replaceAll('\\', '/');
    const second = run('order-2', ['--grep=prepares', '--project=setup', absolute]);
    expect(first.ran).toEqual(['setup > prepares']);
    expect(second.ran).toEqual(['setup > prepares']);
    expect(first.selection).toMatchObject({ projects: ['setup'], files: ['scope/setup.setup.ts'], grep: [{ source: 'prepares', flags: 'gi', from: 'cli' }], notComparable: [] });
    expect(second.selection).toEqual(first.selection);
  }, 120_000);

  it('counts a requested project with its dependencies: here, --project main is every project', () => {
    const none = run('projects-none', [PLAIN]);
    const main = run('projects-main', [PLAIN, '--project', 'main']);
    const both = run('projects-both', [PLAIN, '--project', 'setup', 'main']);
    // `main` runs `setup`: asking for it runs what a run without --project runs.
    expect(main.ran).toEqual(none.ran);
    expect(both.ran).toEqual(none.ran);
    expect([main.selection.projects, both.selection.projects]).toEqual([null, null]);
    expect(new Set([none, main, both].map((each) => each.selection.id)).size).toBe(1);
  }, 180_000);

  it('tells a file filter, --grep, --grep-invert, -g and --no-deps apart', () => {
    const files = run('files', [PLAIN]).selection;
    const grep = run('grep', [PLAIN, '-g', 'selected']).selection;
    const grepLong = run('grep-long', [PLAIN, '--grep', 'selected']).selection;
    const invert = run('invert', [PLAIN, '--grep-invert', 'nothing']).selection;
    const noDeps = run('no-deps', [PLAIN, '--no-deps', '--project', 'main']);
    expect(grep).toEqual(grepLong);
    expect(invert.grepInvert).toEqual([{ source: 'nothing', flags: 'gi', from: 'cli' }]);
    expect(noDeps.ran).toEqual(['main > runs when selected']);
    expect(noDeps.selection).toMatchObject({ projects: ['main'], noDeps: true });
    const ids = [files, grep, invert, noDeps.selection].map((selection) => selection.id);
    expect(new Set(ids).size).toBe(ids.length);
  }, 180_000);

  it.runIf(GV_IS_GREP_INVERT)('reads -gv as --grep-invert on Playwright 1.52 and 1.53', () => {
    const short = run('gv', [PLAIN, '-gv', 'nothing']).selection;
    const long = run('gv-long', [PLAIN, '--grep-invert', 'nothing']).selection;
    expect(short.grepInvert).toEqual([{ source: 'nothing', flags: 'gi', from: 'cli' }]);
    expect(short).toEqual(long);
  }, 120_000);

  it('counts --repeat-each', () => {
    const plain = run('repeat-none', [PLAIN]).selection;
    const repeat = run('repeat', [PLAIN, '--repeat-each', '2']).selection;
    expect(repeat.repeatEach).toBe(2);
    expect(repeat.id).not.toBe(plain.id);
  }, 120_000);

  it('records the npm script as a label, never in the id; none under npx, which sets npm_lifecycle_event to npx', () => {
    const plain = run('script-none', [PLAIN]).selection;
    const script = run('script', [PLAIN], { npm_lifecycle_event: 'test:smoke' }).selection;
    const npx = run('script-npx', [PLAIN], { npm_lifecycle_event: 'npx' }).selection;
    expect([plain.script, script.script, npx.script]).toEqual([null, 'test:smoke', null]);
    expect(script.id).toBe(plain.id);
  }, 120_000);

  it('follows LOUPE_RUN_SCOPE: full is a plain run of the config, partial is never compared', () => {
    const plain = run('scope-plain', []).selection;
    const full = run('scope-full', [PLAIN, '--project', 'main'], { LOUPE_RUN_SCOPE: 'full' }).selection;
    const partial = run('scope-partial', [PLAIN], { LOUPE_RUN_SCOPE: 'partial' }).selection;
    expect(full.id).toBe(plain.id);
    expect(full).toMatchObject({ projects: null, files: [], notComparable: [] });
    expect(partial.notComparable).toEqual(['env']);
  }, 180_000);
});
