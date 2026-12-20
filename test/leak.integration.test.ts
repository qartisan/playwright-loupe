import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACROSS_CUT, CANARY, EXCLUDE_ACROSS_CUT, EXCLUDE_KEPT_CHARS, HOMES, LATE, OUTPUT_LIMIT_CHARS, SECRETS, acrossCut } from '../fixtures/leak/homes.js';
import { MIN_CUT_START } from '../src/core/history/read.js';
import { homePaths } from '../scripts/home-paths.mjs';
import type { LoupeReport, Step, TestCase } from '../src/schema/v2.js';
import { REDACTED } from '../src/shared/redaction.js';
import { MIN_PLAYWRIGHT_TRACE_VIEWER, isBelow } from '../src/core/support.js';
import { OUTPUT_LIMIT } from '../src/core/output.js';
import { GENERIC_HOMES, createPathRewriter } from '../src/core/paths.js';
import { REPORT_WRITTEN, ROOT, assertBuilt, readCapture } from './helpers/fixtures.js';
import { freshFolder, playwright } from './helpers/runs.js';
import { ISOLATED_GIT, NO_CI } from './helpers/git.js';
import { readRunFile } from './helpers/history.js';

/**
 * Home directories in every place a report can hold one, written by a real run of
 * fixtures/leak.config.ts: `report.json` and `index.html` hold neither the real
 * home nor the canary user name. Not the real user name: a short or common one
 * (`runner`) would be found anywhere.
 */
describe('the leak canary', () => {
  let outputFolder: string;
  let status: number | null;
  let output: string;
  let report: LoupeReport;
  let homeTests: TestCase[];

  beforeAll(() => {
    assertBuilt();
    const run = playwright(['test', '--config', 'fixtures/leak.config.ts']);
    ({ status, output, report: outputFolder } = run);
    report = run.readReport();
    homeTests = report.tests.filter((test) => test.file === 'leak.spec.ts');
  }, 120_000);

  const files = (): string[] => ['report.json', 'index.html'].map((file) => readFileSync(path.join(outputFolder, file), 'utf8'));

  it('fails every test, on purpose', () => {
    expect(status, output).toBe(1);
    expect(homeTests).toHaveLength(HOMES.length);
    expect(homeTests.every((test) => test.outcome === 'failed')).toBe(true);
  });

  it('really writes a home in every place, masked', () => {
    const masked = expect.stringContaining('~');
    expect(report.projects[0]?.name).toEqual(masked);
    for (const test of homeTests) {
      const attempt = test.attempts[0];
      const step = attempt?.steps.find((candidate: Step) => candidate.title.startsWith('step '));
      const [soft, thrown] = attempt?.errors ?? [];
      expect(test.project).toEqual(masked);
      expect(test.title).toEqual(masked);
      expect(test.suitePath[0]).toEqual(masked);
      expect(test.tags[0]).toEqual(masked);
      expect(test.annotations.map((annotation) => annotation.description)).toEqual([masked, masked]);
      expect(step?.title).toEqual(masked);
      expect(soft?.message).toEqual(masked);
      expect(thrown?.message).toEqual(masked);
      expect(thrown?.stack).toEqual(masked);
      expect(attempt?.stdout.text).toEqual(masked);
      expect(attempt?.stderr.text).toEqual(masked);
      expect(attempt?.attachments.map((attachment) => attachment.name)).toEqual(expect.arrayContaining([masked]));
    }
  });

  it('holds no secret: in a tag, a dimension value, or the name of a dimension', () => {
    for (const text of files()) {
      for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
      expect(text).not.toContain('c0lon');
    }
    const test = report.tests.find((candidate) => candidate.file === 'secrets.spec.ts');
    // Two secrets become one name, with their values merged; one holding the `:` gives no name of its own.
    expect(test?.dimensions).toEqual({ [REDACTED]: ['x', 'y', 'z'], kept: [REDACTED] });
    expect(test?.tags).toEqual([`@${REDACTED}:x`, `@${REDACTED}:y`, `@${REDACTED}`, `@${REDACTED}:z`, `@kept:${REDACTED}`]);
    expect(report.dimensions.map((dimension) => dimension.name)).toEqual(expect.arrayContaining([REDACTED, 'kept']));
  });

  it('holds no secret in the names of the files it wrote, each attachment keeping its own file', () => {
    const names = readdirSync(path.join(outputFolder, 'data'), { recursive: true, encoding: 'utf8' }).join('\n');
    expect(names).toContain('attachment.txt');
    for (const secret of Object.values(SECRETS)) {
      for (const part of secret.split(':')) expect(names).not.toContain(part);
    }
    const test = report.tests.find((candidate) => candidate.title === 'holds secrets in its attachments');
    const attachments = test?.attempts[0]?.attachments ?? [];
    expect(attachments.map((attachment) => attachment.name)).toEqual([`log ${REDACTED}`, `log ${REDACTED}`, 'clean name', 'clean name']);
    expect(attachments.map((attachment) => path.basename(attachment.path ?? ''))).toEqual(['attachment.txt', 'attachment-1.txt', 'attachment-2.txt', 'attachment-3.txt']);
    expect(attachments.map((attachment) => readFileSync(path.join(outputFolder, attachment.path ?? ''), 'utf8').charAt(0))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('holds no canary name', () => {
    for (const text of files()) expect(text.toLowerCase()).not.toContain(CANARY);
  });

  it('holds no real home', () => {
    const home = homedir();
    // A single segment (`/root`) can be anything in a path: it keeps its boundaries, and is no name to find.
    if (home.split(/[\\/]/).filter(Boolean).length < 2) return;
    for (const text of files()) {
      expect(text).not.toContain(home);
      expect(text).not.toContain(JSON.stringify(home).slice(1, -1));
    }
  });

  it('masks a secret or a home running across the cut of a long output, before the cut', () => {
    expect(OUTPUT_LIMIT_CHARS).toBe(OUTPUT_LIMIT);
    // The start of a word, 3 characters or more: the filler, `[redacted]` and `~/` hold none.
    const part = (text: string, word: string): string | null => {
      for (let length = word.length; length >= 3; length--) if (text.includes(word.slice(0, length))) return word.slice(0, length);
      return null;
    };
    // A real home of one segment (`/root`) is no name to find, as above.
    const realHome = homedir().split(/[\\/]/).filter(Boolean).length >= 2;
    let checked = 0;
    for (const [index, { stream, value, word }] of ACROSS_CUT.entries()) {
      if (value.startsWith('-L') && !realHome) continue;
      checked++;
      const test = report.tests.find((candidate) => candidate.title === `writes a long ${stream} with value ${index} across the cut`);
      const output = test?.attempts[0]?.[stream];
      expect(part(output?.text ?? '', word), `value ${index}`).toBeNull();
      expect(output?.truncated, `value ${index}`).toBe(true);
      expect(output?.text.length).toBeLessThanOrEqual(OUTPUT_LIMIT);
      // Positive control: unmasked, the output cut at the limit holds all of the word but its last character.
      expect(part(acrossCut(value, word).slice(0, OUTPUT_LIMIT), word), `value ${index}`).toBe(word.slice(0, -1));
    }
    expect(checked).toBeGreaterThanOrEqual(2);
  });

  it('holds no canary name in the names of the files it wrote', () => {
    const names = readdirSync(path.join(outputFolder, 'data'), { recursive: true, encoding: 'utf8' });
    expect(names.length).toBeGreaterThan(0);
    expect(names.join('\n').toLowerCase()).not.toContain(CANARY);
  });

  it('holds no home, canary name or secret with the bundled trace viewer on', () => {
    const result = playwright(['test', '--config', 'fixtures/leak.config.ts'], { LOUPE_TRACE_VIEWER: 'bundled' });
    result.readReport();
    const folder = result.report;
    // Below its minimum Playwright, the option is on and nothing is copied: the canary holds either way.
    const copied = !isBelow(createRequire(import.meta.url)('@playwright/test/package.json').version, MIN_PLAYWRIGHT_TRACE_VIEWER);
    expect(existsSync(path.join(folder, 'trace-viewer', 'index.html'))).toBe(copied);
    for (const file of ['report.json', 'index.html']) {
      const text = readFileSync(path.join(folder, file), 'utf8');
      expect(text.toLowerCase()).not.toContain(CANARY);
      for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
      const home = homedir();
      if (home.split(/[\\/]/).filter(Boolean).length >= 2) expect(text).not.toContain(home);
    }
  }, 120_000);

  it('masks a home before a tag is split into a dimension, whose names match the definitions', () => {
    const names = report.dimensions.map((dimension) => dimension.name);
    for (const test of report.tests) {
      expect(names).toEqual(expect.arrayContaining(Object.keys(test.dimensions)));
    }
    expect(names).toContain('reads');
    // POSIX: the home before the first `:` is a masked name. Windows: the drive is not taken for a prefix.
    expect(names).toContain('~/a.json');
    expect(names).not.toContain('C');
    const inPosix = homeTests.find((test) => test.title === 'reads ~/a.json');
    expect(inPosix?.dimensions['~/a.json']).toEqual(['value']);
    expect(inPosix?.dimensions['reads']).toContain('~/a.json');
  });

  it('keeps two attachments of an attempt apart when their names hold a home', () => {
    for (const test of homeTests) {
      const stored = test.attempts[0]?.attachments.filter((attachment) => /^(?:file|other) /.test(attachment.name)) ?? [];
      expect(stored.map((attachment) => path.basename(attachment.path ?? ''))).toEqual(['attachment.txt', 'attachment-1.txt']);
      const bodies = stored.map((attachment) => readFileSync(path.join(outputFolder, attachment.path ?? ''), 'utf8'));
      expect(bodies).toEqual(['x'.repeat(5000), 'y'.repeat(5000)]);
    }
  });

  it('passes the check of the scripts that publish a report', () => {
    for (const text of files()) expect(homePaths(text)).toEqual([]);
  });
});

/**
 * The canary with a selection on the command line: a secret of `redact.env` in
 * `--grep-invert`, a canary home in a file filter that names no file (kept as
 * written, masked), and the absolute path of the test folder, under the real
 * home on most machines (made relative). The run files and the embedded
 * history hold the selection too: their canary is the one with history below.
 */
describe('the leak canary with a selection', () => {
  let outputFolder: string;
  let report: LoupeReport;
  let status: number | null;
  let output: string;

  beforeAll(() => {
    assertBuilt();
    const folder = path.join(ROOT, 'fixtures', 'leak').replaceAll('\\', '/');
    // Leaves out no test: the secret is only there to be masked.
    const run = playwright(['test', '--config', 'fixtures/leak.config.ts', '--grep-invert', `${SECRETS.LOUPE_LEAK_SECRET}-never`, `/home/${CANARY}/gone.spec.ts`, folder]);
    ({ status, output, report: outputFolder } = run);
    report = run.readReport();
  }, 120_000);

  const files = (): string[] => ['report.json', 'index.html'].map((file) => readFileSync(path.join(outputFolder, file), 'utf8'));

  it('really runs the suite with the selection, masked (positive control)', () => {
    expect(status, output).toBe(1);
    expect(report.tests.length).toBeGreaterThan(HOMES.length);
    expect(report.run.selection.grepInvert).toEqual([{ source: `${REDACTED}-never`, flags: 'gi', from: 'cli' }]);
    expect(report.run.selection.files).toEqual(['leak', '~/gone.spec.ts']);
    expect(report.run.selection.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('holds no secret, canary name or real home', () => {
    const home = homedir();
    for (const text of files()) {
      for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
      expect(text.toLowerCase()).not.toContain(CANARY);
      if (home.split(/[\\/]/).filter(Boolean).length >= 2) {
        expect(text).not.toContain(home);
        expect(text).not.toContain(JSON.stringify(home).slice(1, -1));
      }
      expect(homePaths(text)).toEqual([]);
    }
  });
});

/**
 * The canary with history on: the run files Loupe writes and the history it
 * embeds hold no home, canary name or secret either; and a value added to
 * `redact.env` after a run was recorded is masked in the next report's history.
 * Both runs have a selection (brief 29): the late value in `--grep-invert`, a
 * secret and a canary home in file filters that name no file, and the absolute
 * path of the test folder.
 */
describe('the leak canary with history', () => {
  let workDir: string;
  let history: string;
  let first: string;
  let second: string;
  let outputs: string;

  const run = (name: string, env: Record<string, string> = {}): string => {
    const result = playwright(['test', '--config', 'fixtures/leak.config.ts', ...SELECTION], { LOUPE_HISTORY: 'on', LOUPE_HISTORY_DIR: history, ...env });
    result.readReport();
    outputs += result.output;
    return result.report;
  };
  // The test folder keeps every test in.
  const SELECTION = [
    '--grep-invert',
    `${LATE.value}-never`,
    `/home/${CANARY}/gone.spec.ts`,
    `${SECRETS.LOUPE_LEAK_SECRET}-gone.spec.ts`,
    path.join(ROOT, 'fixtures', 'leak').replaceAll('\\', '/'),
  ];
  const runPaths = (): string[] => readdirSync(path.join(history, 'runs')).map((name) => path.join(history, 'runs', name));
  // Run files are gzipped: searched decompressed, or a leak would pass unseen.
  const runFiles = (): string[] => runPaths().map(readRunFile);
  const block = (folder: string): string => {
    const html = readFileSync(path.join(folder, 'index.html'), 'utf8');
    return /<script id="loupe-history" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1] ?? '';
  };

  beforeAll(() => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-leak-history-'));
    history = path.join(workDir, 'loupe-history');
    outputs = '';
    // Both runs are excluded with a reason holding a secret across its cut: in the run files, and in the block
    // of the second (its own reason, and the first run's read back).
    first = run('first', { LOUPE_EXCLUDE: EXCLUDE_ACROSS_CUT });
    // The late value is now in redact.env: the run of `first`, recorded in clear, is read back masked.
    second = run('second', { LOUPE_FIXTURE_LATE_REDACT: '1', LOUPE_EXCLUDE: EXCLUDE_ACROSS_CUT });
  }, 240_000);

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('records both runs, and embeds the first in the second', () => {
    expect(runFiles(), outputs).toHaveLength(2);
    expect(outputs).not.toContain('Loupe: history');
    expect(block(first)).toBe('null');
    expect((JSON.parse(block(second)) as { runs: unknown[] }).runs).toHaveLength(1);
  });

  it('searches the run files decompressed: it finds what they hold in clear, which their raw bytes hide (positive control)', () => {
    for (const file of runPaths()) {
      const raw = readFileSync(file);
      // The gzip magic number: a search of the bytes on disk would see nothing.
      expect([raw[0], raw[1]]).toEqual([0x1f, 0x8b]);
      expect(raw.toString('latin1')).not.toContain('historyVersion');
    }
    // The first run recorded the late value in clear (it was not in redact.env yet): the canary must see it.
    expect(runFiles().filter((text) => text.includes(LATE.value))).toHaveLength(1);
    expect(runPaths().filter((file) => readFileSync(file).toString('latin1').includes(LATE.value))).toEqual([]);
  });

  it('the run files and the embedded history hold no canary name, secret or real home', () => {
    const home = homedir();
    for (const text of [...runFiles(), block(second)]) {
      expect(text.toLowerCase()).not.toContain(CANARY);
      for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
      if (home.split(/[\\/]/).filter(Boolean).length >= 2) {
        expect(text).not.toContain(home);
        expect(text).not.toContain(JSON.stringify(home).slice(1, -1));
      }
      expect(homePaths(text)).toEqual([]);
    }
  });

  it('records the selection of both runs, masked, and embeds the first one masked with the value added later (positive control)', () => {
    type File = { run: { selection: { id: string | null; files: string[]; grepInvert: Array<{ source: string }> } } };
    const [older, newer] = runFiles()
      .map((text) => JSON.parse(text) as File & { run: { startedAt: string } })
      .sort((a, b) => a.run.startedAt.localeCompare(b.run.startedAt));
    const masked = ['leak', '~/gone.spec.ts', `${REDACTED}-gone.spec.ts`].sort();
    expect(older?.run.selection.files).toEqual(masked);
    // Recorded in clear by the first run, which did not redact it yet; masked by the second.
    expect(older?.run.selection.grepInvert).toEqual([{ source: `${LATE.value}-never`, flags: 'gi', from: 'cli' }]);
    expect(newer?.run.selection.grepInvert).toEqual([{ source: `${REDACTED}-never`, flags: 'gi', from: 'cli' }]);
    // Masked differently, so never compared: the safe direction.
    expect(older?.run.selection.id).not.toBe(newer?.run.selection.id);
    const embedded = JSON.parse(block(second)) as { selections: Array<{ id: string | null; grepInvert: Array<{ source: string }>; files: string[] }> };
    expect(embedded.selections).toHaveLength(1);
    expect(embedded.selections[0]).toMatchObject({ id: older?.run.selection.id, files: masked, grepInvert: [{ source: `${REDACTED}-never` }] });
  });

  it('masks a secret running across the cut of an exclusion reason, before the cut', () => {
    const secret = SECRETS.LOUPE_LEAK_OTHER;
    const part = (text: string): string | null => {
      for (let length = secret.length; length >= 3; length--) if (text.includes(secret.slice(0, length))) return secret.slice(0, length);
      return null;
    };
    // Positive control: cut before masking, all of the secret but its last character stays.
    expect(part(EXCLUDE_ACROSS_CUT.slice(0, EXCLUDE_KEPT_CHARS))).toBe(secret.slice(0, -1));
    const files = runFiles().map((text) => JSON.parse(text) as { run: { excluded: { reason: string } | null } });
    const embedded = JSON.parse(block(second)) as { current: { excluded: string | null }; runs: Array<{ excluded: string | null }> };
    const reasons = [...files.map((file) => file.run.excluded?.reason), embedded.current.excluded, embedded.runs[0]?.excluded];
    expect(reasons).toHaveLength(4);
    for (const reason of reasons) {
      // Leaks first: what a cut made before masking leaves in clear.
      expect(part(reason ?? '')).toBeNull();
      expect(reason?.startsWith('rrr'), String(reason)).toBe(true);
    }
  });

  it('masks in the next report a value added to redact.env later and cut short at the end of a stored extract', () => {
    const title = 'fails with a value redacted only later, across the cut of its extract';
    type File = { tests: Array<{ t: string[]; f?: Array<{ x?: string; xc?: boolean }> }> };
    const failure = (text: string) => (JSON.parse(text) as File).tests.find((test) => test.t.at(-1) === title)?.f?.[0];
    // Positive control: the run recorded before the value joined redact.env keeps its start, flagged as cut.
    const stored = runFiles().map(failure).filter((entry) => entry?.x?.includes(LATE.value.slice(0, 3)));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.xc).toBe(true);
    const kept = [...LATE.value].findIndex((_, index) => stored[0]?.x?.endsWith(LATE.value.slice(0, LATE.value.length - index)));
    expect(LATE.value.length - kept).toBeGreaterThanOrEqual(8);
    expect(LATE.value.length - kept).toBeLessThan(LATE.value.length);
    // In the next report, the extract of that failure ends masked: no start of the value, of MIN_CUT_START characters or more.
    const signatures = (JSON.parse(block(second)) as { signatures: Array<[string | null, string | null]> }).signatures;
    const extract = signatures.map(([, text]) => text ?? '').find((text) => text.includes('x'.repeat(100)));
    expect(extract?.endsWith(REDACTED)).toBe(true);
    expect(extract?.includes(LATE.value.slice(0, MIN_CUT_START))).toBe(false);
  });

  it('masks in the next report a value added to redact.env after a run was recorded', () => {
    // Recorded in clear by the first run, which did not redact it: the run file is never rewritten.
    expect(runFiles().filter((text) => text.includes(LATE.value))).toHaveLength(1);
    expect(readFileSync(path.join(second, 'report.json'), 'utf8')).not.toContain(LATE.value);
    const embedded = block(second);
    expect(embedded).not.toContain(LATE.value);
    expect(embedded).toContain(`late value ${REDACTED} in the message`);
  });
});

/**
 * The canary with a notes file (loupe.notes.json): what people write about a run is masked on read before it
 * is embedded, and a file that cannot be read is reported without its text. The file sits in the test's work
 * folder, named by LOUPE_FIXTURE_NOTES (fixtures/leak.config.ts). What Loupe writes is searched whole, apart from
 * Playwright's output: fixtures/helpers/loupe-capture.ts copies it to LOUPE_FIXTURE_CAPTURE, every line of a
 * multi-line message included.
 */
describe('the leak canary with notes', () => {
  const home = homedir();
  // A real home of one segment (`/root`) is no name to find, as above.
  const realHome = home.split(/[\\/]/).filter(Boolean).length >= 2;
  /** Every value the notes file holds that the report must not: a canary home, the real home, a secret, the late value. */
  const VALUES = [`/home/${CANARY}/notes`, `C:\\Users\\${CANARY}\\notes`, ...(realHome ? [path.join(home, 'notes')] : []), SECRETS.LOUPE_LEAK_SECRET, LATE.value];
  const TEXT = `see ${VALUES.join(' and ')}`;
  let workDir: string;
  let history: string;
  let notesFile: string;
  let second: string;
  let invalid: string;
  let outputs: string;
  let invalidOutput: string;
  /** What Loupe itself wrote in each run, from the capture. */
  const written: Record<string, string> = {};

  const run = (name: string, env: Record<string, string> = {}): { folder: string; output: string } => {
    const result = playwright(['test', '--config', 'fixtures/leak.config.ts'], {
      LOUPE_HISTORY: 'on',
      LOUPE_HISTORY_DIR: history,
      // The late value is in redact.env from the start: the notes file is read whole on every run, with its redaction.
      LOUPE_FIXTURE_LATE_REDACT: '1',
      LOUPE_FIXTURE_NOTES: notesFile,
      LOUPE_FIXTURE_CAPTURE: path.join(workDir, `loupe-output-${name}.txt`),
      ...env,
    });
    // The capture first: its failure explains a missing report.
    written[name] = readCapture(path.join(workDir, `loupe-output-${name}.txt`), `Exit code ${result.status}.\n${result.output}`);
    result.readReport();
    return { folder: result.report, output: result.output };
  };
  const block = (folder: string): string => /<script id="loupe-history" type="application\/json">(.*?)<\/script>/s.exec(readFileSync(path.join(folder, 'index.html'), 'utf8'))?.[1] ?? '';
  /** The values found in `text`, raw or JSON-escaped (a Windows home in a JSON string doubles its backslashes). */
  const found = (text: string): string[] => VALUES.filter((value) => text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1)));
  /**
   * Everything that must not be in what Loupe writes to the terminal: the values (the secret, the late value, both
   * canary homes, the real home's notes folder), and so the notes text, and the canary name. Not any home path, as
   * the report and run-file checks look for: in the terminal, Loupe names folders as the person needs them to find
   * them, absolute across Windows drives (`path.relative` has no other form: the report folder of a run on D:\ with
   * a temporary folder under C:\Users\RUNNER~1). The terminal is not published, and Playwright prints absolute paths
   * in the same log. What must never reach it is a `redact.env` value or the content of the notes file.
   */
  const leaks = (text: string): string[] => [...found(text), ...(text.toLowerCase().includes(CANARY) ? [CANARY] : [])];

  beforeAll(() => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-leak-notes-'));
    history = path.join(workDir, 'loupe-history');
    mkdirSync(path.join(workDir, 'notes'));
    notesFile = path.join(workDir, 'notes', 'loupe.notes.json');
    outputs = '';
    // The first run: no notes file yet.
    outputs += run('first').output;
    const [file] = readdirSync(path.join(history, 'runs')).map((name) => JSON.parse(readRunFile(path.join(history, 'runs', name))) as { run: { id: string } });
    // Between the runs, an entry for the first run, as a person would write it.
    writeFileSync(notesFile, `{\n  "notesVersion": 1,\n  "runs": [\n    ${JSON.stringify({ run: file?.run.id, exclude: TEXT, note: TEXT })}\n  ]\n}\n`);
    const next = run('second');
    second = next.folder;
    outputs += next.output;
    // A file that cannot be read, the syntax error next to the values: a missing comma before "note".
    writeFileSync(notesFile, `{ "notesVersion": 1, "runs": [ { "run": "x", "exclude": ${JSON.stringify(TEXT)} "note": ${JSON.stringify(TEXT)} } ] }\n`);
    const broken = run('invalid');
    invalid = broken.folder;
    invalidOutput = broken.output;
  }, 360_000);

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("matches the entry and embeds the first run's note and reason, masked: ~ and the redaction marker (positive control)", () => {
    expect(outputs).not.toContain('Loupe: history');
    const embedded = JSON.parse(block(second)) as { notesFile: string; runs: Array<{ note?: string; notesExcluded?: string }> };
    expect(embedded.notesFile).toBe('read');
    expect(embedded.runs).toHaveLength(1);
    const [entry] = embedded.runs;
    for (const text of [entry?.note, entry?.notesExcluded]) {
      expect(text, String(text)).toMatch(/^see /);
      expect(text).toContain('~');
      expect(text).toContain(REDACTED);
    }
  });

  it('finds the raw values in a notes file holding them (positive control of the search)', () => {
    const probe = path.join(workDir, 'probe.json');
    writeFileSync(probe, `{ "note": ${JSON.stringify(TEXT)} }`);
    expect(found(readFileSync(probe, 'utf8'))).toEqual(VALUES);
    expect(readFileSync(probe, 'utf8').toLowerCase()).toContain(CANARY);
  });

  it('the report and its embedded history hold none of them', () => {
    for (const file of ['index.html', 'report.json']) {
      const text = readFileSync(path.join(second, file), 'utf8');
      expect(found(text), file).toEqual([]);
      expect(text.toLowerCase(), file).not.toContain(CANARY);
      expect(homePaths(text), file).toEqual([]);
    }
  });

  it("captures what Loupe writes, and only that: its messages whole, none of Playwright's lines (positive control)", () => {
    const capture = written['invalid'] ?? '';
    // Loupe's own writes: the history warning, and the end message, written with a line break before it.
    expect(capture).toMatch(/^Loupe: history: .*loupe\.notes\.json/m);
    expect(capture).toContain('\nLoupe report written to ');
    // Playwright's: its progress lines, which print the canary's titles in clear, in the run's output only.
    expect(invalidOutput).toContain('Running ');
    expect(invalidOutput.toLowerCase()).toContain(CANARY);
    expect(capture).not.toContain('Running ');
  });

  it('would find a value on a continuation line of a warning (positive control of the search)', () => {
    const capture = written['invalid'] ?? '';
    for (const value of VALUES) {
      // As a multi-line message would print it: a problem listed under its first line.
      const continued = capture.replace(/^(Loupe: history: .*)$/m, `$1\n  - entry runs[0]: ${value}`);
      expect(continued).not.toBe(capture);
      expect(leaks(continued), value).toEqual(expect.arrayContaining([value]));
    }
    expect(leaks(capture.replace(/^(Loupe: history: .*)$/m, `$1\n  - /home/${CANARY}`))).toContain(CANARY);
  });

  it('would find a redact.env value and the notes text in a Loupe line, and only a home path is let through (positive control of the narrowing)', () => {
    const capture = written['invalid'] ?? '';
    const end = /^Loupe report written to .*$/m;
    const warning = /^Loupe: history: .*$/m;
    expect(capture).toMatch(end);
    expect(capture).toMatch(warning);
    // A redact.env value in the end message, the notes text in the warning: each line still found.
    const secret = capture.replace(end, (line) => `${line} ${SECRETS.LOUPE_LEAK_SECRET}`);
    expect(leaks(secret)).toEqual(expect.arrayContaining([SECRETS.LOUPE_LEAK_SECRET]));
    const late = capture.replace(end, (line) => `${line} ${LATE.value}`);
    expect(leaks(late)).toEqual(expect.arrayContaining([LATE.value]));
    const notes = capture.replace(warning, (line) => `${line} ${TEXT}`);
    expect(leaks(notes)).toEqual(expect.arrayContaining(VALUES));
    // The end message as the Windows runner prints it, across drives: a home path, and the only thing let through.
    const across = capture.replace(end, 'Loupe report written to C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\loupe-leak-notes-x\\invalid');
    expect(homePaths(across)).not.toEqual([]);
    expect(leaks(across)).toEqual([]);
  });

  it('what Loupe writes holds none of them, in any run: every line, the warning of the first two runs absent', () => {
    expect(Object.keys(written)).toEqual(['first', 'second', 'invalid']);
    // Positive control: each capture holds Loupe's end message, so the capture worked in that run.
    for (const [name, capture] of Object.entries(written)) expect(capture, name).toContain(`\n${REPORT_WRITTEN}`);
    for (const [name, capture] of Object.entries(written)) expect(leaks(capture), name).toEqual([]);
    expect(`${written['first']}${written['second']}`).not.toContain('Loupe: history');
  });

  it('an invalid file: one warning, with a line and column; its entries ignored', () => {
    const warnings = (written['invalid'] ?? '').split(/\r?\n/).filter((line) => line.includes('Loupe: history'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^Loupe: history: .*loupe\.notes\.json.*line \d+, column \d+/);
    expect((JSON.parse(block(invalid)) as { notesFile: string }).notesFile).toBe('invalid');
    expect(found(readFileSync(path.join(invalid, 'index.html'), 'utf8'))).toEqual([]);
    // Positive control: the file next to that error holds them all.
    expect(found(readFileSync(notesFile, 'utf8'))).toEqual(VALUES);
  });
});

/**
 * The canary with uncommitted changes (`run.git.dirty`): a dirty scratch repository, with a secret in a modified
 * file and canary names on an untracked file, a staged file and an untracked folder. Playwright's own capture is on
 * (`captureGitInfo: { diff: true }`), so its `metadata.gitDiff` holds the secret, within Loupe's reach. The report
 * says only that the tree is dirty: no name, path or change reaches the report folder, the history (run files
 * decompressed, the embedded block) or the terminal. Three positive controls: the read saw the dirty tree, the
 * secret was in the metadata (a reporter writes it to a control file), and the names are in git's own output (the
 * test writes it to another one), both found by the same search.
 */
describe('the leak canary with uncommitted changes', () => {
  const SECRET = 'loupe-dirty-secret-5c1e9a07';
  const NAMES = {
    modified: 'loupe-dirty-modified-3b8f.txt',
    untracked: 'loupe-dirty-untracked-91d2.txt',
    staged: 'loupe-dirty-staged-4e6a.txt',
    folder: 'loupe-dirty-folder-c07b',
  };
  const NEEDLES = [SECRET, ...Object.values(NAMES)];
  let work: string;
  let result: ReturnType<typeof playwright>;
  let report: LoupeReport;
  let history: string;
  let dump: string;
  let status: string;

  /** Every file under `folder`, as text: gzipped files decompressed, so a run file cannot hide a leak. */
  function files(folder: string): Array<{ file: string; text: string }> {
    if (!existsSync(folder)) return [];
    return readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .map((name) => path.join(folder, name))
      .filter((file) => statSync(file).isFile())
      .map((file) => {
        const bytes = readFileSync(file);
        return { file, text: (file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8') };
      });
  }
  /** The needles found in a text, raw or JSON-escaped, and in the file's own name. */
  const found = (file: string, text: string): string[] => NEEDLES.filter((needle) => text.includes(needle) || text.includes(JSON.stringify(needle).slice(1, -1)) || file.includes(needle));

  beforeAll(() => {
    assertBuilt();
    work = freshFolder('dirty-canary');
    const repo = path.join(work, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Loupe Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, env: { ...process.env, ...ISOLATED_GIT }, encoding: 'utf8' });
    git('init', '--quiet', '--initial-branch=main');
    writeFileSync(path.join(repo, NAMES.modified), 'first line\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'first');
    writeFileSync(path.join(repo, NAMES.modified), `first line\n${SECRET}\n`);
    writeFileSync(path.join(repo, NAMES.untracked), 'x\n');
    writeFileSync(path.join(repo, NAMES.staged), 'x\n');
    git('add', NAMES.staged);
    mkdirSync(path.join(repo, NAMES.folder));
    writeFileSync(path.join(repo, NAMES.folder, 'inner.txt'), 'x\n');
    // Control 3: git's own view of the tree, every name in it.
    status = path.join(work, 'git-status.txt');
    writeFileSync(status, git('status', '--porcelain', '--untracked-files=all'));

    history = path.join(work, 'loupe-history');
    dump = path.join(work, 'metadata.json');
    result = playwright(['test', '--config', 'fixtures/git.config.ts'], {
      ...NO_CI,
      ...ISOLATED_GIT,
      GIT_DIR: path.join(repo, '.git'),
      GIT_WORK_TREE: repo,
      LOUPE_FIXTURE_CAPTURE_GIT: 'diff',
      LOUPE_FIXTURE_METADATA_DUMP: dump,
      LOUPE_HISTORY: 'on',
      LOUPE_HISTORY_DIR: history,
    });
    report = result.readReport();
  }, 120_000);

  it('sees the dirty tree (positive control)', () => {
    expect(result.status, result.output).toBe(0);
    expect(report.run.git.dirty).toBe(true);
    expect(files(path.join(history, 'runs')), result.output).toHaveLength(1);
  });

  it("had the secret within reach, in Playwright's metadata, and the names in git's output (positive controls)", () => {
    const metadata = readFileSync(dump, 'utf8');
    expect((JSON.parse(metadata) as { gitDiff?: string }).gitDiff).toContain(SECRET);
    expect(found(dump, metadata)).toContain(SECRET);
    expect(found(status, readFileSync(status, 'utf8')).sort()).toEqual(Object.values(NAMES).sort());
  });

  it('writes no secret, file name or folder name of the tree, in any file or in its output', () => {
    const written = [...files(result.report), ...files(history)];
    expect(written.map(({ file }) => path.basename(file))).toEqual(expect.arrayContaining(['report.json', 'index.html']));
    expect(written.flatMap(({ file, text }) => found(file, text).map((needle) => `${needle} in ${file}`))).toEqual([]);
    expect(found('', result.output)).toEqual([]);
  });
});

describe('homePaths, the check of the scripts that publish a report', () => {
  /** One home of each generic form of the reporter, at least. */
  const FORMS = [
    '/home/bob/x',
    '/Users/bob/x',
    '/var/home/bob/x',
    '/root/x',
    '/mnt/c/Users/bob/x',
    '/mnt/D/users/bob/x',
    '/cygdrive/c/Users/bob/x',
    '/c/Users/bob/x',
    'C:\\Users\\bob\\x',
    'C:/Users/bob/x',
    // A Windows 8.3 short home (GitHub's runners: C:\Users\RUNNER~1 for C:\Users\runneradmin).
    'C:\\Users\\RUNNER~1\\AppData\\x',
    'C:/Users/RUNNER~1/AppData/x',
    '\\\\wsl$\\Ubuntu\\home\\bob\\x',
    '\\\\wsl.localhost\\Ubuntu\\home\\bob\\x',
    // Converted by Playwright on Windows (src/core/paths.ts).
    '\\home\\bob\\x',
    '\\Users\\bob\\x',
    '\\users\\John bob\\x',
    '\\var\\home\\bob\\x',
    '\\root\\x',
    '\\mnt\\c\\Users\\bob\\x',
    '\\cygdrive\\c\\Users\\bob\\x',
    '\\c\\Users\\bob\\x',
    'wsl$\\Ubuntu\\home\\bob\\x',
    'wsl.localhost\\Ubuntu\\home\\bob\\x',
  ];

  it('has a sample of every generic home of the reporter', () => {
    for (const entry of GENERIC_HOMES) {
      const form = new RegExp(`^(?:${entry.source})`);
      expect(FORMS.some((sample) => form.test(sample)), `no sample for ${entry.source}`).toBe(true);
    }
  });

  it('finds every generic form, raw and JSON-escaped', () => {
    for (const form of FORMS) {
      expect(homePaths(form, '/nowhere'), form).not.toEqual([]);
      expect(homePaths(JSON.stringify(form), '/nowhere'), form).not.toEqual([]);
    }
  });

  it('finds nothing in what the reporter makes of every generic form', () => {
    const paths = createPathRewriter({ roots: ['/opt/app'], home: null });
    for (const form of FORMS) {
      for (const text of [form, JSON.stringify(form)]) expect(homePaths(paths.text(text), '/nowhere'), text).toEqual([]);
    }
  });

  it('leaves a URL path, a masked path and another mount alone', () => {
    for (const text of ['http://host/home/bob/x', '~/x', '/mnt/data/x', 'GET /a/users/42', '/opt/x', 'src\\home\\bob\\x', '~\\x', '\\mnt\\data\\x', 'mywsl$\\Ubuntu\\home\\bob\\x']) {
      expect(homePaths(text, '/nowhere'), text).toEqual([]);
    }
  });
});
