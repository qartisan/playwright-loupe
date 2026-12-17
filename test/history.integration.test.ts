import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFileName, streamHash } from '../src/core/history/runFile.js';
import type { EmbeddedHistory, EmbeddedRun, HistoryRunFile } from '../src/schema/history-v1.js';
import { analyzeHistory, countsForRun } from '../src/shared/history.js';
import { daysAgo, makeRunFile, putRunFile, readRunFile } from './helpers/history.js';
import { PLAYWRIGHT_CLI as CLI, ROOT, assertBuilt, playwright, playwrightEnv, readReport } from './helpers/fixtures.js';

const CONFIG = 'fixtures/history.config.ts';

/** The CI markers of `detectCi`: they decide the origin and the run id. */
const CI_MARKERS = ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'TF_BUILD', 'CIRCLECI', 'JENKINS_URL', 'BITBUCKET_BUILD_NUMBER', 'BUILDKITE', 'TRAVIS'];
/**
 * The commit and branch variables of `detectGit` (docs/schema/v2.md, "Git and
 * CI detection"). They are read without their provider's marker, so this
 * repository's own CI (GITHUB_SHA) would put its commit in the snapshot.
 */
const GIT_VARIABLES = [
  'GITHUB_SHA',
  'GITHUB_HEAD_REF',
  'GITHUB_REF_NAME',
  'GITHUB_REF_TYPE',
  'CI_COMMIT_SHA',
  'CI_COMMIT_BRANCH',
  'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME',
  'BUILD_SOURCEVERSION',
  'BUILD_SOURCEBRANCHNAME',
  'CIRCLE_SHA1',
  'CIRCLE_BRANCH',
  'GIT_COMMIT',
  'GIT_BRANCH',
  'BITBUCKET_COMMIT',
  'BITBUCKET_BRANCH',
  'BUILDKITE_COMMIT',
  'BUILDKITE_BRANCH',
  'TRAVIS_COMMIT',
  'TRAVIS_BRANCH',
  'TRAVIS_PULL_REQUEST_BRANCH',
];

/**
 * Blank, so a run in this repository's CI is a local run without git
 * information unless a test sets them. LOUPE_GIT_LOCAL keeps the commit and
 * branch of this checkout out of the snapshot.
 */
const LOCAL: Record<string, string> = {
  ...Object.fromEntries([...CI_MARKERS, ...GIT_VARIABLES].map((name) => [name, ''])),
  PWTEST_WATCH: '',
  LOUPE_ENV: '',
  LOUPE_EXCLUDE: '',
  LOUPE_GIT_LOCAL: '0',
};

let workDir: string;
/** A new history folder and report folder for one case. */
function folders(name: string): { history: string; report: string; env: Record<string, string> } {
  const history = path.join(workDir, name, 'loupe-history');
  const report = path.join(workDir, name, 'report');
  return { history, report, env: { ...LOCAL, LOUPE_HISTORY: 'on', LOUPE_HISTORY_DIR: history, LOUPE_FIXTURE_OUTPUT: report } };
}

/**
 * A new output folder (`--output`) for one run: Playwright empties it at the start of a run and keeps
 * `.last-run.json` there, so no two runs (of this file or another) share one.
 */
function results(): string {
  return mkdtempSync(path.join(workDir, 'results-'));
}

function runFiles(history: string): string[] {
  const runs = path.join(history, 'runs');
  return existsSync(runs) ? readdirSync(runs).sort() : [];
}

function readRun(history: string, name: string): HistoryRunFile {
  return JSON.parse(readRunFile(path.join(history, 'runs', name))) as HistoryRunFile;
}

/** The embedded history of a report folder's index.html: null, or the block. */
function embedded(reportFolder: string): EmbeddedHistory | null {
  const html = readFileSync(path.join(reportFolder, 'index.html'), 'utf8');
  const text = /<script id="loupe-history" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1];
  if (text === undefined) throw new Error('No #loupe-history block in index.html');
  return JSON.parse(text) as EmbeddedHistory | null;
}

/** What does not change between runs: no id, time, duration or version. */
function projection(run: HistoryRunFile): unknown {
  return {
    ...run,
    loupeVersion: '<version>',
    playwrightVersion: '<version>',
    run: { ...run.run, id: '<id>', reportRunId: '<report id>', startedAt: '<date>', durationMs: '<ms>' },
    tests: run.tests.map(({ d: _d, ...test }) => test),
  };
}

beforeAll(() => {
  assertBuilt();
  workDir = mkdtempSync(path.join(tmpdir(), 'loupe-history-it-'));
});

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('history: a plain run', () => {
  let history: string;
  let output: string;
  let reportRunId: string;

  beforeAll(() => {
    const run = folders('plain');
    history = run.history;
    output = playwright(['test', '--config', CONFIG, '--output', results()], run.env).output;
    reportRunId = readReport(run.report, output).run.id;
  }, 120_000);

  it('writes one run file and the .gitignore', () => {
    expect(readFileSync(path.join(history, '.gitignore'), 'utf8')).toBe('*\n');
    const files = runFiles(history);
    expect(files, output).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{8}T\d{6}\.\d{3}Z-[0-9a-f]{8}-[0-9a-f-]{36}\.json\.gz$/);
  });

  it('records the expected content', () => {
    const run = readRun(history, runFiles(history)[0] as string);
    expect(run.run.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(runFiles(history)[0]).toBe(runFileName(run.run.startedAt, streamHash(run.run.stream), run.run.id));
    expect(projection(run)).toMatchSnapshot();
  });

  it("links to its report: report.json's run.id", () => {
    const run = readRun(history, runFiles(history)[0] as string);
    expect(run.run.reportRunId).toBe(reportRunId);
  });

  it('prints no history warning', () => {
    expect(output).not.toContain('Loupe: history');
  });

  it('embeds no history on a first run', () => {
    expect(embedded(path.join(workDir, 'plain', 'report'))).toBeNull();
  });
});

describe('history: the embedded window', () => {
  it('the next run embeds the run before it, never itself', () => {
    const run = folders('embed');
    const first = readReport(run.report, playwright(['test', '--config', CONFIG, '--output', results()], run.env).output);
    const [firstFile] = runFiles(run.history);
    // The second run is excluded: the block gives the current run's facts, the exclusion as the run file records it.
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, LOUPE_EXCLUDE: '  staging restored  ' });
    const second = readReport(run.report, result.output);
    expect(result.output).not.toContain('Loupe: history');
    const value = embedded(run.report);
    const past = readRun(run.history, firstFile as string);
    expect(value?.runs.map((entry) => [entry.id, entry.reportRunId])).toEqual([[past.run.id, first.run.id]]);
    expect(value?.stream).toEqual(fixtureStream());
    const secondFile = runFiles(run.history).find((name) => name !== firstFile) as string;
    // The id of the file this run wrote: random outside CI and merges, so computed once per run.
    const secondRun = readRun(run.history, secondFile).run;
    expect(secondRun.id).toMatch(/^[0-9a-f-]{36}$/);
    expect([value?.current, value?.skipped]).toEqual([{ origin: 'local', excluded: 'staging restored', id: secondRun.id }, 0]);
    expect(secondRun.excluded).toEqual({ reason: 'staging restored' });
    // Retries per project, as the run file of that run has them.
    expect(value?.runs[0]?.projects).toEqual(past.run.projects.map((project) => [project.name, project.retries]));
    expect(value?.runs[0]?.projects.length).toBeGreaterThan(0);
    expect(value?.runs[0]?.sameSignatures).toBe(true);
    // One status per test of this report, for its one past run.
    expect(value?.cells).toBe(second.tests.map((test) => ({ passed: 'P', failed: 'F', flaky: 'K', skipped: 'S' })[test.outcome]).join(''));
    expect(value?.failures.length).toBeGreaterThan(0);
  }, 120_000);
});

describe('history: runs compared by their selection (brief 29)', () => {
  it('each run is compared with the previous run of the same selection, written in any order; --last-failed never', () => {
    const run = folders('selection');
    // Its own output folder: --last-failed reads the .last-run.json there, which no other test file writes.
    const output = path.join(workDir, 'selection', 'results');
    let steps = 0;
    const step = (args: string[]) => {
      // A report folder of its own: a run that writes no report fails here, never reads the previous one.
      const folder = path.join(workDir, 'selection', `report-${steps++}`);
      const result = playwright(['test', ...args, '--output', output], { ...run.env, LOUPE_FIXTURE_OUTPUT: folder });
      const report = readReport(folder, result.output);
      const block = embedded(folder);
      const file = runFiles(run.history).map((name) => readRun(run.history, name)).find((entry) => entry.run.reportRunId === report.run.id);
      if (file === undefined) throw new Error(`no run file for ${args.join(' ')}\n${result.output}`);
      return { report, file, analysis: block === null ? null : analyzeHistory(block, report) };
    };
    const plain = step(['--config', CONFIG]);
    // Two file filters that both select the one spec file: a path (made relative to the config folder) and a
    // regular expression (kept as written).
    const grep = step(['--config', CONFIG, '--grep', 'passes|fails', '--grep-invert', 'expected', 'history/outcomes.spec.ts', 'outcomes']);
    // The same selection, its options in another order and the two values of one option swapped.
    const again = step(['outcomes', '--grep-invert', 'expected', '--config', CONFIG, 'history/outcomes.spec.ts', '--grep', 'passes|fails']);
    const lastFailed = step(['--config', CONFIG, '--last-failed']);
    const plainAgain = step(['--config', CONFIG]);

    // Every run file records its selection, as its report has it.
    for (const { report, file } of [plain, grep, again, lastFailed, plainAgain]) expect(file.run.selection).toEqual(report.run.selection);
    // Every selection in the message: what each run recorded, read in the CI log when the ids do not compare as expected.
    const selections = JSON.stringify({ plain: plain.file.run.selection, grep: grep.file.run.selection, again: again.file.run.selection }, null, 2);
    expect(grep.file.run.selection?.id, selections).not.toBe(plain.file.run.selection?.id);
    expect(grep.file.run.selection?.files).toEqual(['history/outcomes.spec.ts', 'outcomes']);
    expect(again.file.run.selection?.files).toEqual(grep.file.run.selection?.files);
    expect(again.file.run.selection?.id, selections).toBe(grep.file.run.selection?.id);
    expect(lastFailed.file.run.selection?.notComparable).toEqual(['last-failed']);

    expect(grep.analysis).toMatchObject({ delta: null, noDelta: 'no-earlier-run' });
    expect(again.analysis?.delta?.previous.id).toBe(grep.file.run.id);
    expect(lastFailed.analysis).toMatchObject({ delta: null, noDelta: 'current-not-comparable' });
    // The --last-failed run and the grep runs are skipped: the plain run before them.
    expect(plainAgain.analysis?.delta?.previous.id).toBe(plain.file.run.id);
    const block = plainAgain.analysis?.history as EmbeddedHistory;
    expect(block.selections.map((selection) => selection.id)).toEqual([plain.file.run.selection?.id, grep.file.run.selection?.id]);
    expect(block.runs.map((entry) => [entry.sel, entry.nc])).toEqual([
      [0, undefined],
      [1, undefined],
      [1, undefined],
      [0, ['last-failed']],
    ]);
  }, 240_000);
});

describe('history: loupe.notes.json', () => {
  /** A run of the fixture suite with this notes file; its report, block and the files of the folder after it. */
  function notesRun(run: ReturnType<typeof folders>, notes: string, env: Record<string, string> = {}) {
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, LOUPE_FIXTURE_NOTES: notes, ...env });
    const report = readReport(run.report, result.output);
    return { output: result.output, report, block: embedded(run.report), files: runFiles(run.history) };
  }
  const notesFile = (file: string, runs: unknown[]) => writeFileSync(file, `{\n  "notesVersion": 1,\n  "runs": [\n${runs.map((entry) => `    ${JSON.stringify(entry)},`).join('\n')}\n  ]\n}\n`);
  const idOf = (history: string, name: string) => readRun(history, name).run.id;
  const ran = (code: string | undefined) => code === 'P' || code === 'F' || code === 'K';

  it("a run excluded in the file is excluded from the next run on, at both levels; include: 'all' brings it back", () => {
    const run = folders('notes');
    const notes = path.join(workDir, 'notes', 'loupe.notes.json');
    const first = notesRun(run, notes);
    const second = notesRun(run, notes);
    // No file: the normal case, no warning.
    expect(second.block?.notesFile).toBe('absent');
    // A notes file in the temporary folder: never named by an absolute path, whatever its drive or home (the exact
    // name for a path known by construction is the next test's; other drives and homes are unit-tested).
    const shown = second.block?.notesPath ?? '';
    expect(path.isAbsolute(shown) || path.win32.isAbsolute(shown)).toBe(false);
    expect(shown.endsWith('loupe.notes.json')).toBe(true);
    expect(second.output).not.toContain('Loupe: history');
    const [firstFile] = first.files;
    const secondFile = second.files.find((name) => name !== firstFile) as string;
    const secondContent = readFileSync(path.join(run.history, 'runs', secondFile));

    // The second run was bad: excluded after the fact, with a note on the first one, the trailing comma of a paste left in.
    notesFile(notes, [
      { run: idOf(run.history, secondFile), exclude: 'staging was down' },
      { run: idOf(run.history, firstFile as string), note: 'first run after the refactor' },
    ]);
    const third = notesRun(run, notes);
    expect(third.output, third.output).not.toContain('Loupe: history');
    const block = third.block as EmbeddedHistory;
    expect(block.notesFile).toBe('read');
    expect(block.runs.map(({ excluded, notesExcluded, note }) => ({ excluded, notesExcluded, note }))).toEqual([
      { excluded: null, notesExcluded: undefined, note: 'first run after the refactor' },
      { excluded: null, notesExcluded: 'staging was down', note: undefined },
    ]);
    // The run file is never rewritten.
    expect(readFileSync(path.join(run.history, 'runs', secondFile)).equals(secondContent)).toBe(true);

    // Run level: the delta compares with the first run, not the excluded second one.
    const analysis = analyzeHistory(block, third.report);
    expect(analysis.delta?.previous.id).toBe(idOf(run.history, firstFile as string));
    // Test level: the second run's results are not counted, so each test has its first run and this one at most.
    const width = block.runs.length;
    const current = { passed: 'P', failed: 'F', flaky: 'K', skipped: 'S' } as const;
    const expected = third.report.tests.map((test, index) => [ran(block.cells[index * width]), ran(current[test.outcome])].filter(Boolean).length);
    expect(analysis.tests.map((test) => test.counters.considered)).toEqual(expected);
    expect(expected.some((count) => count > 0)).toBe(true);

    // include: 'all' brings it back at both levels.
    const fourth = notesRun(run, notes, { LOUPE_FIXTURE_INCLUDE: 'all' });
    const all = fourth.block as EmbeddedHistory;
    expect(all.include).toBe('all');
    const excludedRun = all.runs.find((entry) => entry.notesExcluded !== undefined) as EmbeddedRun;
    expect(excludedRun.id).toBe(idOf(run.history, secondFile));
    const id = fourth.report.run.selection.id;
    expect([countsForRun({ ...all, include: 'all' }, excludedRun, id), countsForRun({ ...all, include: 'full' }, excludedRun, id)]).toEqual([true, false]);
    const column = all.runs.indexOf(excludedRun);
    const withAll = analyzeHistory(all, fourth.report);
    const allWidth = all.runs.length;
    const considered = fourth.report.tests.map((test, index) =>
      [...Array.from({ length: allWidth }, (_, run) => ran(all.cells[index * allWidth + run])), ran(current[test.outcome])].filter(Boolean).length,
    );
    expect(withAll.tests.map((test) => test.counters.considered)).toEqual(considered);
    expect(fourth.report.tests.some((_, index) => ran(all.cells[index * allWidth + column]))).toBe(true);
  }, 240_000);

  it('a custom history.notes under the config folder is named by its path from there, on every OS', () => {
    // Relative to fixtures/ and never created: the same drive and no home in the way by construction, and no
    // notes file read from fixtures/ (the run sees none: absent).
    const run = folders('notes-custom');
    // The first run of a stream embeds no block: the second has one.
    notesRun(run, 'custom-notes/team-notes.json');
    const result = notesRun(run, 'custom-notes/team-notes.json');
    expect([result.block?.notesFile, result.block?.notesPath]).toEqual(['absent', 'custom-notes/team-notes.json']);
    expect(existsSync(path.join(ROOT, 'fixtures', 'custom-notes'))).toBe(false);
  }, 120_000);

  it('an exclusion at launch and one in the file on the same run: excluded, both reasons kept', () => {
    const run = folders('notes-both');
    const notes = path.join(workDir, 'notes-both', 'loupe.notes.json');
    const first = notesRun(run, notes, { LOUPE_EXCLUDE: 'database restored' });
    notesFile(notes, [{ run: idOf(run.history, first.files[0] as string), exclude: 'staging was down' }]);
    const second = notesRun(run, notes);
    expect([second.block?.runs[0]?.excluded, second.block?.runs[0]?.notesExcluded]).toEqual(['database restored', 'staging was down']);
  }, 120_000);

  it('an invalid file: one warning that locates the error, its entries ignored, the report and the run recorded; off: never read', () => {
    const run = folders('notes-invalid');
    const notes = path.join(workDir, 'notes-invalid', 'loupe.notes.json');
    const first = notesRun(run, notes);
    // Valid entries, then a stray bracket: the whole file is ignored.
    writeFileSync(notes, `{\n  "notesVersion": 1,\n  "runs": [\n    { "run": "${idOf(run.history, first.files[0] as string)}", "exclude": "x" } ]\n  ]\n}\n`);
    const second = notesRun(run, notes);
    expect(second.output.match(/Loupe: history/g)).toHaveLength(1);
    expect(second.output).toMatch(/Loupe: history: \S*loupe\.notes\.json is invalid, so its entries are ignored: it is not valid JSON at line 5, column 3 \(expected "," or "}"\)\. The report is not affected\./);
    expect(second.files).toHaveLength(2);
    expect([second.block?.notesFile, second.block?.runs[0]?.notesExcluded]).toEqual(['invalid', undefined]);

    const off = notesRun(run, 'off');
    expect(off.output).not.toContain('Loupe: history');
    expect([off.block?.notesFile, off.block?.notesPath, off.files.length]).toEqual(['off', null, 3]);
  }, 180_000);
});

describe('history: runs that are never written', () => {
  it('history off writes nothing, and the report is written', () => {
    const run = folders('off');
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, LOUPE_HISTORY: 'off' });
    readReport(run.report, result.output);
    expect(existsSync(run.history)).toBe(false);
    expect(embedded(run.report)).toBeNull();
  }, 120_000);

  it('--list writes nothing', () => {
    const run = folders('list');
    const result = playwright(['test', '--config', CONFIG, '--output', results(), '--list'], run.env);
    readReport(run.report, result.output);
    expect(existsSync(run.history)).toBe(false);
  }, 120_000);

  it('a run where no test ran (an empty shard) writes nothing, and embeds no id for itself', () => {
    const run = folders('empty');
    // One file, not fully parallel: shard 2/2 gets no test.
    const result = playwright(['test', '--config', CONFIG, '--output', results(), '--shard', '2/2'], run.env);
    const report = readReport(run.report, result.output);
    expect(report.tests.some((test) => test.attempts.length > 0)).toBe(false);
    expect(existsSync(run.history)).toBe(false);
    // After a recorded run, the empty shard has a block, whose current.id is null: no file of its own.
    readReport(run.report, playwright(['test', '--config', CONFIG, '--output', results()], run.env).output);
    expect(runFiles(run.history)).toHaveLength(1);
    readReport(run.report, playwright(['test', '--config', CONFIG, '--output', results(), '--shard', '2/2'], run.env).output);
    expect(runFiles(run.history)).toHaveLength(1);
    const value = embedded(run.report);
    expect(value?.runs).toHaveLength(1);
    expect(value?.current.id).toBeNull();
  }, 120_000);
});

describe('history: blobs and merge-reports', () => {
  let history: string;
  let blobs: string;
  const merge = (env: Record<string, string> = {}) =>
    playwright(['merge-reports', '--reporter', path.join(ROOT, 'dist', 'index.js'), blobs], {
      ...LOCAL,
      LOUPE_HISTORY: 'on',
      LOUPE_HISTORY_DIR: history,
      LOUPE_OUTPUT_FOLDER: path.join(workDir, 'merge', 'merged'),
      ...env,
    });
  /** Runs the suite with the blob reporter next to Loupe, into `blobs`. */
  const shardRun = (name: string) => {
    blobs = path.join(workDir, 'merge', name);
    const run = folders(`merge-${name}`);
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, LOUPE_HISTORY_DIR: history, LOUPE_FIXTURE_BLOB: blobs });
    readReport(run.report, result.output);
    if (!existsSync(blobs) || readdirSync(blobs).length === 0) throw new Error(`No blob written.\n${result.output}`);
  };

  beforeAll(() => {
    history = path.join(workDir, 'merge', 'loupe-history');
    shardRun('blobs-1');
  }, 120_000);

  it('a run that writes a blob does not write history', () => {
    expect(existsSync(history)).toBe(false);
  });

  it('merge-reports writes the run, as merge-<hash> outside CI, and a re-merge rewrites the same file', () => {
    const first = merge();
    expect(first.output).not.toContain('Loupe: history');
    const files = runFiles(history);
    expect(files, first.output).toHaveLength(1);
    expect(files[0]).toMatch(/-merge-[0-9a-f]{8}\.json\.gz$/);
    const run = readRun(history, files[0] as string);
    expect([run.run.merged, run.run.origin]).toEqual([true, 'local']);
    expect(run.tests).toHaveLength(5);

    // Its own earlier file is not its past: nothing else to embed.
    merge();
    expect(runFiles(history)).toEqual(files);
    expect(embedded(path.join(workDir, 'merge', 'merged'))).toBeNull();
  }, 120_000);

  it('in CI, a re-run of the merge job alone rewrites the same file', () => {
    rmSync(history, { recursive: true, force: true });
    const ci = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' };
    merge(ci);
    const files = runFiles(history);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-github-actions-4242-[0-9a-f]{8}\.json\.gz$/);
    expect(readRun(history, files[0] as string).run.origin).toBe('ci');
    merge({ ...ci, GITHUB_RUN_ATTEMPT: '2' });
    expect(runFiles(history)).toEqual(files);
  }, 120_000);

  it('a real re-run of the tests makes a new file', () => {
    rmSync(history, { recursive: true, force: true });
    merge();
    const before = runFiles(history);
    shardRun('blobs-2');
    // The shard writes a blob, not history: its own report has a block (the merged run before it, another stream
    // since merge-reports runs without the config's environment), and no id for itself.
    const shard = embedded(path.join(workDir, 'merge-blobs-2', 'report'));
    expect(shard).not.toBeNull();
    expect(shard?.current.id).toBeNull();
    merge();
    const after = runFiles(history);
    expect(after).toHaveLength(2);
    expect(after).toEqual(expect.arrayContaining(before));
    const merged = embedded(path.join(workDir, 'merge', 'merged'));
    expect(merged?.runs.map((entry) => entry.id)).toEqual([readRun(history, before[0] as string).run.id]);
    // The merged run's own id, merge-<hash>, as its file is named.
    const written = after.find((name) => !before.includes(name)) as string;
    expect(merged?.current.id).toBe(readRun(history, written).run.id);
    expect(merged?.current.id).toMatch(/^merge-[0-9a-f]{8}$/);
  }, 240_000);
});

/** The stream of a fixture run: environment from fixtures/loupe.config.ts unless LOUPE_ENV, origin local. */
const fixtureStream = (environment = 'fixtures') => ({ environment, origin: 'local' });

/** `playwright test` on the history fixture, asynchronous so that two can run at once, each with its own transform cache. */
function runAsync(env: Record<string, string>): Promise<string> {
  const cacheDir = mkdtempSync(path.join(tmpdir(), 'loupe-pw-cache-'));
  return new Promise<string>((resolve) => {
    const child = spawn(process.execPath, [CLI, 'test', '--config', CONFIG, '--output', results()], { cwd: ROOT, env: playwrightEnv({ PWTEST_CACHE_DIR: cacheDir, ...env }) });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('close', () => {
      rmSync(cacheDir, { recursive: true, force: true });
      resolve(output);
    });
  });
}

describe('history: reading the folder', () => {
  it('corrupt files and a file of a newer Loupe in the window: one warning, the report, the run recorded, the files untouched', () => {
    const run = folders('corrupt');
    const now = Date.now();
    const corrupt = putRunFile(run.history, makeRunFile({ id: 'corrupt', startedAt: daysAgo(now, 1), stream: fixtureStream() }), '{"historyVersion":1,');
    const newer = putRunFile(run.history, makeRunFile({ id: 'newer', startedAt: daysAgo(now, 2), stream: fixtureStream() }), '{"historyVersion":2}');
    // Plain JSON under a run file name: it does not decompress.
    const plain = putRunFile(run.history, makeRunFile({ id: 'plain', startedAt: daysAgo(now, 3), stream: fixtureStream() }), Buffer.from('{"historyVersion":1}'));
    const result = playwright(['test', '--config', CONFIG, '--output', results()], run.env);
    readReport(run.report, result.output);
    const warnings = result.output.split('\n').filter((line) => line.includes('Loupe: history'));
    expect(warnings, result.output).toEqual([
      `Loupe: history: skipped 2 corrupt run files: ${[corrupt, plain].sort().map((name) => `runs/${name}`).join(', ')}; skipped a run file written by a newer Loupe: runs/${newer}. The report is not affected.`,
    ]);
    expect(runFiles(run.history)).toHaveLength(4);
    // Every file of the window skipped: a block with no run, not null, so the report can say why.
    expect(embedded(run.report)).toMatchObject({ runs: [], skipped: 3 });
    expect(readRunFile(path.join(run.history, 'runs', corrupt))).toBe('{"historyVersion":1,');
    expect(readRunFile(path.join(run.history, 'runs', newer))).toBe('{"historyVersion":2}');
    expect(readFileSync(path.join(run.history, 'runs', plain), 'utf8')).toBe('{"historyVersion":1}');
  }, 120_000);

  it('a report that ends in another stream than the one read at the start: the window of the end stream is read', () => {
    const run = folders('late-branch');
    const now = Date.now();
    // Only the end stream's own window reaches its second run: from the start stream, it is another stream, read for its newest run only.
    const end = { ...fixtureStream(), branch: 'late' };
    putRunFile(run.history, makeRunFile({ id: 'end-newest', startedAt: daysAgo(now, 1), stream: end }));
    const corrupt = putRunFile(run.history, makeRunFile({ id: 'end-older', startedAt: daysAgo(now, 2), stream: end }), '{"historyVersion":1,');
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, LOUPE_FIXTURE_LATE_BRANCH: 'late' });
    readReport(run.report, result.output);
    const warnings = result.output.split('\n').filter((line) => line.includes('Loupe: history'));
    expect(warnings, result.output).toEqual([`Loupe: history: skipped a corrupt run file: runs/${corrupt}. The report is not affected.`]);
    const recorded = runFiles(run.history).filter((name) => !name.includes('-end-'));
    expect(recorded).toHaveLength(1);
    expect(readRun(run.history, recorded[0] as string).run.stream).toEqual({ environment: 'fixtures', origin: 'local', branch: 'late' });
  }, 120_000);

  it('a history folder that cannot be used: one warning, the report is written', () => {
    const run = folders('unusable');
    mkdirSync(run.history, { recursive: true });
    // A file where runs/ should be: reading and writing fail on every platform.
    writeFileSync(path.join(run.history, 'runs'), '');
    const result = playwright(['test', '--config', CONFIG, '--output', results()], run.env);
    readReport(run.report, result.output);
    const warnings = result.output.split('\n').filter((line) => line.includes('Loupe: history'));
    expect(warnings, result.output).toHaveLength(1);
    expect(warnings[0]).toMatch(/^Loupe: history: the history folder could not be read \(.*\); this run was not recorded \(.*\)\. The report is not affected\.$/);
  }, 120_000);
});

describe('history: retention', () => {
  it('two runs of two streams at once, on one folder: each keeps maxRuns of its own stream, a third stream keeps its runs, old runs leave every stream', async () => {
    const run = folders('retention');
    const now = Date.now();
    const seed = (environment: string, days: number[]) =>
      days.map((day) => putRunFile(run.history, makeRunFile({ id: `${environment}-${day}`, startedAt: daysAgo(now, day), stream: fixtureStream(environment) })));
    const [a1, a2] = seed('a', [1, 2, 3, 4, 5]);
    const [b1, b2] = seed('b', [1, 2, 3, 4, 5]);
    const third = seed('c', [1, 2, 3, 4, 5]);
    const [abandoned] = seed('gone', [91]);
    const env = { ...run.env, LOUPE_FIXTURE_MAX_RUNS: '3' };
    const outputs = await Promise.all([
      runAsync({ ...env, LOUPE_ENV: 'a', LOUPE_FIXTURE_OUTPUT: path.join(run.report, 'a') }),
      runAsync({ ...env, LOUPE_ENV: 'b', LOUPE_FIXTURE_OUTPUT: path.join(run.report, 'b') }),
    ]);
    for (const output of outputs) expect(output).not.toContain('Loupe: history');
    const left = runFiles(run.history);
    const ofStream = (environment: string) => left.filter((name) => name.includes(`-${streamHash(fixtureStream(environment))}-`));
    // The new run, then the two newest seeded runs.
    for (const [environment, newest] of [['a', [a1, a2]], ['b', [b1, b2]]] as const) {
      expect(ofStream(environment)).toHaveLength(3);
      expect(ofStream(environment)).toEqual(expect.arrayContaining([...newest]));
    }
    expect(ofStream('c')).toEqual([...third].sort());
    expect(left).not.toContain(abandoned);
  }, 120_000);
});

describe('history: a run in CI', () => {
  // The checkout's own commit: Playwright reads it too when it detects GitHub Actions (captureGitInfo).
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  it.each([
    ['github-actions', { GITHUB_ACTIONS: 'true', GITHUB_SHA: head, GITHUB_RUN_ID: '4242' }],
    ['azure-pipelines', { TF_BUILD: 'True', BUILD_SOURCEVERSION: head, BUILD_BUILDID: '4242' }],
  ])('%s: origin ci, the commit, and the CI run id in the run id', (provider, ci) => {
    const run = folders(`ci-${provider}`);
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, ...ci });
    readReport(run.report, result.output);
    const files = runFiles(run.history);
    expect(files, result.output).toHaveLength(1);
    const recorded = readRun(run.history, files[0] as string);
    expect(recorded.run.id).toMatch(new RegExp(`^${provider}-4242-[0-9a-f]{8}$`));
    expect([recorded.run.origin, recorded.run.ciProvider, recorded.run.git.commit]).toEqual(['ci', provider, head]);
    expect(files[0]).toMatch(new RegExp(`-${provider}-4242-[0-9a-f]{8}\\.json\\.gz$`));
  }, 120_000);
});

describe('history: the id of the current run in CI', () => {
  it('the block of the second CI run embeds the id of the file it wrote', () => {
    const run = folders('ci-id');
    const ci = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ATTEMPT: '1' };
    readReport(run.report, playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, ...ci, GITHUB_RUN_ID: '5001' }).output);
    const result = playwright(['test', '--config', CONFIG, '--output', results()], { ...run.env, ...ci, GITHUB_RUN_ID: '5002' });
    readReport(run.report, result.output);
    const written = runFiles(run.history).find((name) => name.includes('-github-actions-5002-')) as string;
    expect(written, result.output).toBeDefined();
    const value = embedded(run.report);
    expect(value?.current.id).toBe(readRun(run.history, written).run.id);
    expect(value?.current.id).toMatch(/^github-actions-5002-[0-9a-f]{8}$/);
  }, 120_000);
});

describe('history: the default folder overlapping the report folder', () => {
  it('one warning, the report is written, no history', () => {
    const dir = path.join(workDir, 'overlap');
    mkdirSync(dir);
    // The config sits in the report folder (outputFolder '.'), so the default loupe-history is inside it.
    const config = path.join(dir, 'playwright.config.mjs');
    writeFileSync(
      config,
      `export default ${JSON.stringify({
        testDir: path.join(ROOT, 'fixtures', 'history'),
        reporter: [[path.join(ROOT, 'dist', 'index.js'), { outputFolder: '.' }]],
        projects: [{ name: 'history' }],
      })};\n`,
    );
    // history.dir is not set, and an empty LOUPE_HISTORY leaves the default: on.
    const result = playwright(['test', '--config', config, '--output', path.join(workDir, 'overlap-results')], { ...LOCAL, LOUPE_HISTORY: '', LOUPE_HISTORY_DIR: '' });
    readReport(dir, result.output);
    expect(result.output.match(/Loupe: history is off for this run/g), result.output).toHaveLength(1);
    expect(existsSync(path.join(dir, 'loupe-history'))).toBe(false);
  }, 120_000);
});

describe('history: a run without git information, one project, no retries setting', () => {
  /**
   * The reader rejects a run file without run.git or run.projects as corrupt:
   * the writer must write both when git is unknown, or such a project loses
   * every run from its window. Outside any git repository, without CI
   * variables, with one unnamed project and no retries setting. The local git
   * read is on (it fails), off, or git is not on PATH at all.
   */
  const VARIANTS = [
    { name: 'the local git read on, outside a repository', env: { LOUPE_GIT_LOCAL: '' }, noGit: false },
    { name: 'the local git read off', env: { LOUPE_GIT_LOCAL: '0' }, noGit: false },
    // POSIX only: on Windows, cmd.exe and npx need a PATH this test cannot narrow down to node alone.
    ...(process.platform === 'win32' ? [] : [{ name: 'git not on PATH', env: { LOUPE_GIT_LOCAL: '' }, noGit: true }]),
  ];

  it.each(VARIANTS)('$name: both runs write git and projects, and the second reads the first back', ({ name, env, noGit }) => {
    const dir = path.join(workDir, `no-git-${VARIANTS.findIndex((variant) => variant.name === name)}`);
    mkdirSync(dir);
    // The point of the test: the config directory, where the local git read starts, is in no repository.
    expect(() => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, stdio: 'pipe' })).toThrow();
    const config = path.join(dir, 'playwright.config.mjs');
    const report = path.join(dir, 'report');
    // No projects (one unnamed project), no retries setting.
    writeFileSync(config, `export default ${JSON.stringify({ testDir: path.join(ROOT, 'fixtures', 'history'), workers: 1, reporter: [[path.join(ROOT, 'dist', 'index.js'), { outputFolder: report }]] })};\n`);
    const runEnv = { ...LOCAL, ...env, LOUPE_HISTORY: 'on', LOUPE_HISTORY_DIR: path.join(dir, 'loupe-history') };
    const run = (): string => {
      if (!noGit) return playwright(['test', '--config', config, '--output', path.join(dir, 'results')], runEnv).output;
      // PATH holds no git (nor anything else): Playwright's CLI is started with node itself, by its full path.
      const result = spawnSync(process.execPath, [CLI, 'test', '--config', config, '--output', path.join(dir, 'results')], { cwd: ROOT, env: playwrightEnv({ ...runEnv, PATH: path.join(dir, 'no-bin') }), encoding: 'utf8' });
      return `${result.stdout}\n${result.stderr}`;
    };
    readReport(report, run());
    const output = run();
    readReport(report, output);
    expect(output).not.toContain('Loupe: history');

    const files = runFiles(path.join(dir, 'loupe-history'));
    expect(files).toHaveLength(2);
    for (const file of files) {
      const recorded = readRun(path.join(dir, 'loupe-history'), file).run;
      expect([recorded.git, recorded.projects]).toEqual([{ commit: null, branch: null }, [{ name: '', retries: 0 }]]);
    }
    const value = embedded(report);
    expect([value?.runs.length, value?.skipped, value?.runs[0]?.projects, value?.runs[0]?.commit, value?.runs[0]?.branch]).toEqual([1, 0, [['', 0]], null, null]);
  }, 120_000);
});

describe('history: origin of a run from the VS Code extension', () => {
  it('a test-server run (what the extension starts) is recorded as ide', async () => {
    const run = folders('ide');
    const cacheDir = mkdtempSync(path.join(tmpdir(), 'loupe-pw-cache-'));
    const child = spawn(process.execPath, [CLI, 'test-server', '-c', CONFIG, '--host', '127.0.0.1'], {
      cwd: ROOT,
      env: playwrightEnv({ PWTEST_CACHE_DIR: cacheDir, ...run.env }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    try {
      const url = await new Promise<string>((resolve, reject) => {
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString();
          const match = /Listening on (ws:\/\/\S+)/.exec(output);
          if (match) resolve(match[1] as string);
        });
        child.on('exit', () => reject(new Error(`test-server exited.\n${output}`)));
      });
      const socket = new WebSocket(url);
      await new Promise((resolve) => socket.addEventListener('open', resolve));
      let id = 0;
      const pending = new Map<number, (message: unknown) => void>();
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number };
        if (message.id !== undefined) pending.get(message.id)?.(message);
      });
      const call = (method: string, params: unknown) =>
        new Promise((resolve) => {
          pending.set(++id, resolve);
          socket.send(JSON.stringify({ id, method, params }));
        });
      await call('initialize', { closeOnDisconnect: true });
      await call('runTests', { locations: [] });
      socket.close();
    } finally {
      child.kill();
      rmSync(cacheDir, { recursive: true, force: true });
    }
    const files = runFiles(run.history);
    expect(files, output).toHaveLength(1);
    const recorded = readRun(run.history, files[0] as string);
    expect([recorded.run.origin, recorded.run.stream]).toEqual(['ide', { environment: 'fixtures', origin: 'ide' }]);
  }, 120_000);
});
