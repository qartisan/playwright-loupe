/**
 * Every Playwright run a test starts, hermetic by construction (brief 29, Part 3b).
 *
 * A run gets two folders of its own: Playwright's output folder (`--output`, which Playwright empties at the start
 * of a `test` run and where it keeps `.last-run.json`) and Loupe's report folder. Both are fresh by default; a test
 * shares one only by naming it (`results`, `report`), as the `--last-failed` test does. Neither can be set any
 * other way: `playwright()` refuses `--output` among the arguments and the report variables in the environment.
 * Before a run, the report its report folder may hold from an earlier run is removed, and a report is read only
 * through the run that wrote it (`PlaywrightRun.readReport`): a step never reads the report of a step before it.
 *
 * The fresh folders sit under one temporary folder per test file, removed after the file. This module registers
 * that hook when a test file imports it: only test files may import it (test/helpers/fixtures.ts is also loaded by
 * the renderer's dev server, which has no test to hook).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import type { LoupeReport } from '../../src/schema/v2.js';
import { ROOT } from './fixtures.js';

/** Playwright's CLI, the one `npx playwright` starts: started with node itself, never through a shell. */
export const PLAYWRIGHT_CLI = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');

/** The variables that set Loupe's report folder: the fixture configs' (`outputFolder`) and Loupe's own. */
export const REPORT_VARIABLES = ['LOUPE_FIXTURE_OUTPUT', 'LOUPE_OUTPUT_FOLDER'] as const;
export type ReportVariable = (typeof REPORT_VARIABLES)[number];

/** What Loupe writes in a report folder and a test reads. */
const REPORT_FILES = ['report.json', 'index.html'];

let root: string | null = null;

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  root = null;
});

/**
 * A path for one run's folder, `name`, that does not exist yet (a run that writes nothing leaves nothing there),
 * under this test file's temporary folder: no two calls give the same one.
 */
export function freshFolder(name: string): string {
  root ??= mkdtempSync(path.join(tmpdir(), 'loupe-runs-'));
  return path.join(mkdtempSync(path.join(root, `${name}-`)), name);
}

/**
 * The environment of a Playwright run started by a test: this process's, without `npm_lifecycle_event`, which
 * `npm test` sets and Loupe would record as the run's npm script; then `env`, which may set it.
 */
export function playwrightEnv(env: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  delete base['npm_lifecycle_event'];
  return { ...base, ...env };
}

/**
 * A Loupe report folder whose report is read once per run: `clear()` before the run removes what an earlier run
 * left, `read()` after it reads the report and throws when the run wrote none. A second `read()` without a
 * `clear()` throws too: what it would read may be an earlier run's.
 */
export interface ReportFolder {
  folder: string;
  clear(): void;
  read(context: string): LoupeReport;
}

export function reportFolder(folder: string = freshFolder('report')): ReportFolder {
  let cleared = false;
  return {
    folder,
    clear() {
      for (const file of REPORT_FILES) rmSync(path.join(folder, file), { force: true });
      cleared = true;
    },
    read(context) {
      if (!cleared) throw new Error(`${folder}: read before a run, or read twice: the report may be an earlier run's.`);
      cleared = false;
      const file = path.join(folder, 'report.json');
      if (!existsSync(file)) throw new Error(`No report produced.\n${context}`);
      return JSON.parse(readFileSync(file, 'utf8')) as LoupeReport;
    },
  };
}

export interface RunOptions {
  /** The working directory; the repository root by default. */
  cwd?: string;
  /** Loupe's report folder, named to share it with another run (or to know it before the run); fresh by default. */
  report?: string;
  /**
   * How the report folder reaches Loupe: `LOUPE_FIXTURE_OUTPUT`, which every fixture config reads as its
   * `outputFolder` (the default), or `LOUPE_OUTPUT_FOLDER`, Loupe's own, for a config that does not read the first.
   */
  reportVariable?: ReportVariable;
  /** Playwright's output folder of a `test` run, named to share it (`.last-run.json` for `--last-failed`); fresh by default. */
  results?: string;
}

/** A Playwright run a test started. */
export interface PlaywrightRun {
  status: number | null;
  /** Its stdout and stderr. */
  output: string;
  /** Loupe's report folder. */
  report: string;
  /** Playwright's output folder (`--output`); null for a command that runs no test (`merge-reports`). */
  results: string | null;
  /** Its report: read from its folder on the first call, the same report on later ones; throws when the run wrote none. */
  readReport(): LoupeReport;
}

interface Prepared {
  args: string[];
  env: NodeJS.ProcessEnv;
  folders: { report: ReportFolder; results: string | null };
  cacheDir: string;
}

/** The folders of a run are set by this module alone: never by an argument or a variable of the test. */
function refuseFolders(args: string[], env: Record<string, string>): void {
  if (args.some((arg) => arg === '--output' || arg.startsWith('--output='))) {
    throw new Error('Give the output folder as the `results` option, never as --output: a run has a fresh one unless one is named.');
  }
  const named = [...REPORT_VARIABLES, RESULTS_VARIABLE].filter((name) => name in env);
  if (named.length > 0) throw new Error(`Give the folders of a run as options, never as ${named.join(', ')}.`);
}

/** The variable the fixture configs that a test server runs read as their `outputDir`: a test server has no --output. */
const RESULTS_VARIABLE = 'LOUPE_FIXTURE_RESULTS';

/** A transform cache of its own (see `prepare`). */
const cacheFolder = (): string => mkdtempSync(path.join(tmpdir(), 'loupe-pw-cache-'));

function prepare(args: string[], env: Record<string, string>, options: RunOptions): Prepared {
  refuseFolders(args, env);
  const report = reportFolder(options.report);
  report.clear();
  const results = args[0] === 'test' ? (options.results ?? freshFolder('results')) : null;
  // Each run gets its own transform cache, removed afterwards. Vitest runs test files in parallel, so several runs
  // compile the same fixture files at once; from Playwright 1.56, a run that compiles a file deletes the cached
  // entries of that file, including the source map another run has just written, and that run then reports test
  // lines of the compiled file (https://github.com/microsoft/playwright/issues/43601). `PWTEST_CACHE_DIR` is
  // undocumented, but it is the workaround the Playwright maintainers advise there.
  const cacheDir = cacheFolder();
  return {
    // Right after the command: an argument after `--` would be a file filter.
    args: results === null ? args : ['test', '--output', results, ...args.slice(1)],
    env: playwrightEnv({ PWTEST_CACHE_DIR: cacheDir, ...env, [options.reportVariable ?? 'LOUPE_FIXTURE_OUTPUT']: report.folder }),
    folders: { report, results },
    cacheDir,
  };
}

function finish(prepared: Prepared, status: number | null, output: string): PlaywrightRun {
  rmSync(prepared.cacheDir, { recursive: true, force: true });
  const { report, results } = prepared.folders;
  let read: LoupeReport | undefined;
  return { status, output, report: report.folder, results, readReport: () => (read ??= report.read(`Exit code ${status}.\n${output}`)) };
}

/**
 * Runs `playwright <args>`: Playwright's CLI started by node itself, with no shell, so every argument reaches
 * Playwright as written on every OS. Through cmd.exe (what a shell is on Windows), Node joins the arguments
 * unescaped: a `|` or `&` in one splits the command, and the run never sees the rest. A test that means to go
 * through a shell uses `pasteInShell` (test/helpers/fixtures.ts), for `--list` runs only.
 */
export function playwright(args: string[], env: Record<string, string> = {}, options: RunOptions = {}): PlaywrightRun {
  const prepared = prepare(args, env, options);
  const result = spawnSync(process.execPath, [PLAYWRIGHT_CLI, ...prepared.args], { cwd: options.cwd ?? ROOT, env: prepared.env, encoding: 'utf8' });
  const failed = result.error ? `\n${result.error.message}` : '';
  return finish(prepared, result.status, `${result.stdout}\n${result.stderr}${failed}`);
}

/** `playwright`, asynchronous, so that several runs can go at once. */
export function playwrightAsync(args: string[], env: Record<string, string> = {}, options: RunOptions = {}): Promise<PlaywrightRun> {
  const prepared = prepare(args, env, options);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [PLAYWRIGHT_CLI, ...prepared.args], { cwd: options.cwd ?? ROOT, env: prepared.env });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (error) => (output += `\n${error.message}`));
    child.on('close', (status) => resolve(finish(prepared, status, output)));
  });
}

/** A test server a test started (what the VS Code extension starts): one report folder for all its runs. */
export interface TestServer {
  /** Its report folder, rewritten by each run. */
  report: string;
  /** Its output folder (the config's `outputDir`, through LOUPE_FIXTURE_RESULTS). */
  results: string;
  /** What it printed so far. */
  log(): string;
  /** Runs every test, as the extension's "Run all" does; then the report of this run (read once, before the next). */
  runTests(): Promise<{ readReport(): LoupeReport }>;
}

/**
 * Starts `playwright test-server` on `config`, gives it to `body`, then stops it. Its folders are fresh, as for
 * `playwright`; its runs share them, as the extension's do: each run clears the report the run before it left, and
 * its report is read before the next run. `config` must read LOUPE_FIXTURE_OUTPUT as its `outputFolder` and
 * LOUPE_FIXTURE_RESULTS as its `outputDir`: a test server takes neither from its command line.
 */
export async function withTestServer<T>(config: string, env: Record<string, string>, body: (server: TestServer) => Promise<T>): Promise<T> {
  refuseFolders([], env);
  const report = reportFolder();
  const results = freshFolder('results');
  const cacheDir = cacheFolder();
  const child = spawn(process.execPath, [PLAYWRIGHT_CLI, 'test-server', '-c', config, '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: playwrightEnv({ PWTEST_CACHE_DIR: cacheDir, ...env, LOUPE_FIXTURE_OUTPUT: report.folder, [RESULTS_VARIABLE]: results }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stderr.on('data', (chunk: Buffer) => (log += chunk.toString()));
  let socket: WebSocket | undefined;
  try {
    const url = await new Promise<string>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        log += chunk.toString();
        const match = /Listening on (ws:\/\/\S+)/.exec(log);
        if (match) resolve(match[1] as string);
      });
      child.on('exit', () => reject(new Error(`test-server exited.\n${log}`)));
    });
    const open = new WebSocket(url);
    socket = open;
    await new Promise((resolve) => open.addEventListener('open', resolve));
    let id = 0;
    const pending = new Map<number, (message: unknown) => void>();
    open.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number };
      if (message.id !== undefined) pending.get(message.id)?.(message);
    });
    const call = (method: string, params: unknown) =>
      new Promise((resolve) => {
        pending.set(++id, resolve);
        open.send(JSON.stringify({ id, method, params }));
      });
    await call('initialize', { closeOnDisconnect: true });
    return await body({
      report: report.folder,
      results,
      log: () => log,
      async runTests() {
        report.clear();
        await call('runTests', { locations: [] });
        let read: LoupeReport | undefined;
        return { readReport: () => (read ??= report.read(log)) };
      },
    });
  } finally {
    socket?.close();
    child.kill();
    rmSync(cacheDir, { recursive: true, force: true });
  }
}
