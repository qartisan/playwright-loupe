import { execFile, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { sanitizeRemote } from './metadata.js';

type Env = Readonly<Record<string, string | undefined>>;

/** What Loupe reads from the local repository: never an author, an e-mail or a commit message. */
export interface LocalGit {
  /** Full hash of `HEAD`. */
  commit: string | null;
  /** Branch `HEAD` points to; null on a detached checkout. */
  branch: string | null;
  /** `remote.origin.url`, sanitized; null when absent or when it cannot be sanitized. */
  remote: string | null;
}

export interface ReadLocalGitOptions {
  /** Directory git starts its repository search from; passed as `cwd`, never as an argument. */
  cwd: string;
  env: Env;
  /** Per command. */
  timeoutMs: number;
}

export const LOCAL_GIT_TIMEOUT_MS = 2000;

/** SHA-1 or SHA-256 object name. */
const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BRANCH_REF = 'refs/heads/';
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Runs one read-only git command; its trimmed single-line output, or null on
 * any failure: git missing, not a repository, dubious ownership (exit 128),
 * timeout, or output on several lines.
 */
function git(args: readonly string[], options: ReadLocalGitOptions): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile(
        'git',
        args,
        {
          cwd: options.cwd,
          // No lock (`git status` would take one to refresh the index), never a credential prompt.
          env: { ...options.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
          encoding: 'utf8',
          maxBuffer: 64 * 1024,
          windowsHide: true,
        },
        (error, stdout) => {
          const output = String(stdout).trim();
          settle(error || output === '' || CONTROL.test(output) ? null : output);
        },
      );
    } catch {
      settle(null);
      return;
    }
    // Our own timer rather than execFile's `timeout`: the callback waits for stdout
    // to close, which a grandchild process holding it open could delay.
    timer = setTimeout(() => {
      child.kill();
      settle(null);
    }, options.timeoutMs);
    timer.unref();
    child.on('error', () => settle(null));
  });
}

/**
 * Commit, branch and remote of the repository containing `cwd`, from three
 * read-only commands run in parallel. Never throws: a value that cannot be read
 * is null. In a submodule, this is the submodule's own repository.
 */
export async function readLocalGit(options: ReadLocalGitOptions): Promise<LocalGit> {
  const [commit, ref, remote] = await Promise.all([
    git(['rev-parse', '--verify', 'HEAD'], options),
    // Exits 1 on a detached HEAD; the full ref avoids `--short`'s disambiguation (`heads/main`).
    git(['symbolic-ref', '--quiet', 'HEAD'], options),
    git(['config', '--get', 'remote.origin.url'], options),
  ]);
  return {
    commit: commit !== null && HASH.test(commit) ? commit : null,
    branch: ref !== null && ref.startsWith(BRANCH_REF) && ref.length > BRANCH_REF.length ? ref.slice(BRANCH_REF.length) : null,
    remote: remote === null ? null : sanitizeRemote(remote),
  };
}

/**
 * Variables that change how git reads pathspecs: with `GIT_LITERAL_PATHSPECS=1`, `:(top)` would match no file
 * and a changed tree would read as clean. Removed from the environment of the dirty read.
 */
const PATHSPEC_VARIABLES = ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'];

export interface ReadLocalDirtyOptions extends ReadLocalGitOptions {
  /** Absolute paths the run writes (its outputs): never a change. Those outside the repository are left out. */
  outputs: readonly string[];
}

interface SyncGit {
  /** Exit code; null when git did not finish (missing, killed, timed out). */
  status: number | null;
  /** Error code of the spawn: ENOENT (no git), ETIMEDOUT, ENOBUFS (more output than `maxBuffer`). */
  error: string | null;
  /** Whether git wrote anything to stdout. */
  printed: boolean;
  /** stdout, trimmed; empty when `maxBuffer` is 1 (never decoded then). */
  stdout: string;
}

/**
 * Runs one git command synchronously: the caller blocks until git ends or `timeoutMs` passes. stderr is never read.
 * `core.fsmonitor=false`: with fsmonitor on, a `git status` starts a daemon (files under `.git/`) or runs a hook.
 */
function gitSync(args: readonly string[], options: ReadLocalGitOptions, maxBuffer: number): SyncGit {
  const env: Record<string, string | undefined> = { ...options.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const name of PATHSPEC_VARIABLES) delete env[name];
  try {
    const result = spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: options.cwd,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer,
      windowsHide: true,
    });
    const error = (result.error as NodeJS.ErrnoException | undefined)?.code ?? (result.error ? 'ERROR' : null);
    const printed = (result.stdout?.length ?? 0) > 0;
    return { status: result.status, error, printed, stdout: maxBuffer > 1 && printed ? result.stdout.toString('utf8').trim() : '' };
  } catch {
    return { status: null, error: 'ERROR', printed: false, stdout: '' };
  }
}

/** `target` with its symbolic links resolved, as far as it exists: an output folder may not exist yet. */
function realPathAsFarAsExists(target: string): string {
  const missing: string[] = [];
  let current = path.resolve(target);
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(target);
    missing.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(realpathSync.native(current), ...missing);
  } catch {
    return path.resolve(target);
  }
}

/**
 * The outputs as git pathspecs that exclude them, relative to the top of the repository, with `/` and the
 * `literal` magic (a `[` or `*` in a folder name is not a pattern). An output outside the repository is left out
 * (git refuses such a pathspec), and so is the top itself or a folder above it (excluding it would hide every change).
 */
export function outputPathspecs(top: string, outputs: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const fold = (value: string) => (platform === 'win32' || platform === 'darwin' ? value.toLowerCase() : value);
  const realTop = realPathAsFarAsExists(top);
  const specs = new Set<string>();
  for (const output of outputs) {
    const relative = path.relative(fold(realTop), fold(realPathAsFarAsExists(output)));
    if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    // The real spelling of the path below the top: `fold` only served the comparison.
    const real = realPathAsFarAsExists(output).slice(realTop.length + 1);
    specs.add(`:(top,exclude,literal)${real.split(path.sep).join('/')}`);
  }
  return [...specs];
}

/**
 * Whether the working tree of the repository containing `cwd` has uncommitted changes: what `git status` shows
 * across the whole repository (modified, staged and untracked files, submodules as git's settings say), the
 * run's outputs left out. Ignored files never count. Null when it cannot tell: git missing, not a repository,
 * refused, or slower than `timeoutMs` for both commands together.
 *
 * Synchronous on purpose: called from `onBegin`, it ends before Playwright starts the first worker, so a file a
 * test writes never counts. Read-only: no lock (`GIT_OPTIONAL_LOCKS=0`, so the index is never refreshed), no
 * fsmonitor. The output names files: it is never read, only whether there is any (`maxBuffer` of 1: git is
 * killed at its first chunk, which is dropped).
 */
export function readLocalDirty(options: ReadLocalDirtyOptions): boolean | null {
  const started = Date.now();
  const top = gitSync(['rev-parse', '--show-toplevel'], options, 64 * 1024);
  if (top.status !== 0 || top.error !== null || top.stdout === '' || CONTROL.test(top.stdout)) return null;
  const timeoutMs = options.timeoutMs - (Date.now() - started);
  if (timeoutMs <= 0) return null;
  const status = gitSync(
    ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--', ':(top)', ...outputPathspecs(top.stdout, options.outputs)],
    { ...options, timeoutMs },
    1,
  );
  // More than a byte: git was killed at its first chunk, so its exit code says nothing. git writes errors to stderr only.
  if (status.error === 'ENOBUFS') return true;
  if (status.error !== null || status.status !== 0) return null;
  return status.printed;
}

/** What a run writes, to leave out of the dirty read. */
export interface RunOutputsInput {
  /** Each project's `outputDir` (absolute, from the config). */
  projectOutputDirs: readonly string[];
  /** Loupe's report folder and history folder (absolute). */
  outputFolder: string;
  historyDir: string;
  /** `config.reporter`: name and options of each reporter of the run. */
  reporters: ReadonlyArray<readonly [string, unknown?]>;
  configDir: string;
  cwd: string;
  env: Env;
}

/** The nearest folder holding a `package.json`, from `folder` upwards; null when none: Playwright's base for a reporter's default folder. */
function packageJsonFolder(folder: string): string | null {
  for (let current = path.resolve(folder); ; current = path.dirname(current)) {
    if (existsSync(path.join(current, 'package.json'))) return current;
    if (path.dirname(current) === current) return null;
  }
}

/**
 * The folders (and files) a run writes that Loupe knows: each project's `outputDir`, Loupe's report and history
 * folders, and the output of Playwright's `html` and `blob` reporters when the run has them, resolved as Playwright
 * resolves them (1.52 to 1.66): a variable (relative to the working directory), then the option (relative to the
 * config), then the default name next to the nearest `package.json` (the working directory without one).
 */
export function runOutputs(input: RunOutputsInput): string[] {
  const outputs = [...input.projectOutputDirs, input.outputFolder, input.historyDir];
  const fromEnv = (...names: string[]): string | null => {
    const value = names.map((name) => input.env[name]).find((candidate) => candidate);
    return value ? path.resolve(input.cwd, value) : null;
  };
  const option = (options: unknown, key: string): string | null => {
    const value = typeof options === 'object' && options !== null ? (options as Record<string, unknown>)[key] : undefined;
    return typeof value === 'string' && value !== '' ? path.resolve(input.configDir, value) : null;
  };
  const byDefault = (name: string): string => path.resolve(packageJsonFolder(input.configDir) ?? input.cwd, name);
  for (const [name, options] of input.reporters) {
    if (name === 'html') {
      outputs.push(fromEnv('PLAYWRIGHT_HTML_OUTPUT_DIR', 'PLAYWRIGHT_HTML_REPORT') ?? option(options, 'outputFolder') ?? byDefault('playwright-report'));
    } else if (name === 'blob') {
      const file = fromEnv('PLAYWRIGHT_BLOB_OUTPUT_FILE') ?? option(options, 'outputFile');
      outputs.push(file ?? fromEnv('PLAYWRIGHT_BLOB_OUTPUT_DIR') ?? option(options, 'outputDir') ?? byDefault('blob-report'));
    }
  }
  return outputs;
}
