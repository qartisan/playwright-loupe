import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outputPathspecs, readLocalDirty, readLocalGit, runOutputs } from '../src/core/git.js';

const WINDOWS = process.platform === 'win32';

let workDir: string;
/** Git isolated from the user's and the system's config, and from any repository above `workDir`. */
let env: Record<string, string | undefined>;

/** Runs git in a test repository, with a fixed identity for commits. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Loupe Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  }).trim();
}

/** A new repository with one commit on `main`. */
function repo(name: string): { dir: string; head: string } {
  const dir = path.join(workDir, name);
  mkdirSync(dir);
  git(dir, 'init', '--quiet', '--initial-branch=main');
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'first');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

/** A folder holding a fake `git` script, to put alone on PATH. */
function fakeGit(name: string, script: string): string {
  const dir = path.join(workDir, name);
  mkdirSync(dir);
  const file = path.join(dir, 'git');
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return dir;
}

const read = (cwd: string, overrides: Record<string, string | undefined> = {}, timeoutMs = 2000) =>
  readLocalGit({ cwd, env: { ...env, ...overrides }, timeoutMs });

beforeAll(() => {
  workDir = mkdtempSync(path.join(tmpdir(), 'loupe-git-'));
  env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: WINDOWS ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: workDir,
  };
  // Variables a git hook or a CI step may set would point git elsewhere.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('readLocalGit', () => {
  it('reads the commit, the branch and the remote', async () => {
    const { dir, head } = repo('normal');
    git(dir, 'checkout', '--quiet', '-b', 'feature/local-git');
    git(dir, 'remote', 'add', 'origin', 'git@github.com:org/repo.git');
    expect(await read(dir)).toEqual({ commit: head, branch: 'feature/local-git', remote: 'git@github.com:org/repo.git' });
  });

  it('reads the repository from a subfolder (monorepo package)', async () => {
    const { dir, head } = repo('monorepo');
    const pkg = path.join(dir, 'packages', 'e2e');
    mkdirSync(pkg, { recursive: true });
    expect(await read(pkg)).toEqual({ commit: head, branch: 'main', remote: null });
  });

  it('has no branch on a detached HEAD', async () => {
    const { dir, head } = repo('detached');
    git(dir, 'checkout', '--quiet', '--detach');
    expect(await read(dir)).toEqual({ commit: head, branch: null, remote: null });
  });

  it('keeps the full branch name when a tag has the same name', async () => {
    const { dir } = repo('ambiguous');
    git(dir, 'tag', 'main');
    expect((await read(dir)).branch).toBe('main');
  });

  it('has no remote without an origin', async () => {
    const { dir, head } = repo('no-remote');
    git(dir, 'remote', 'add', 'upstream', 'https://github.com/org/upstream.git');
    expect(await read(dir)).toEqual({ commit: head, branch: 'main', remote: null });
  });

  it('removes credentials from the remote', async () => {
    const { dir } = repo('credentials');
    git(dir, 'remote', 'add', 'origin', 'https://user:ghp_secret@github.com/org/repo.git?token=x');
    expect((await read(dir)).remote).toBe('https://github.com/org/repo.git');
  });

  it('drops a remote that cannot be sanitized', async () => {
    const { dir, head } = repo('unsafe-remote');
    git(dir, 'remote', 'add', 'origin', 'user:token@host:org/repo.git');
    expect(await read(dir)).toEqual({ commit: head, branch: 'main', remote: null });
  });

  it('has no commit in a repository without commits', async () => {
    const dir = path.join(workDir, 'empty');
    mkdirSync(dir);
    git(dir, 'init', '--quiet', '--initial-branch=main');
    expect(await read(dir)).toEqual({ commit: null, branch: 'main', remote: null });
  });

  it('is all null outside a repository', async () => {
    const dir = path.join(workDir, 'not-a-repo');
    mkdirSync(dir);
    expect(await read(dir)).toEqual({ commit: null, branch: null, remote: null });
  });

  it('is all null when the folder does not exist', async () => {
    expect(await read(path.join(workDir, 'missing'))).toEqual({ commit: null, branch: null, remote: null });
  });

  it('is all null when git is not installed', async () => {
    const { dir } = repo('no-git');
    const emptyPath = path.join(workDir, 'empty-path');
    mkdirSync(emptyPath);
    expect(await read(dir, { PATH: emptyPath, Path: emptyPath })).toEqual({ commit: null, branch: null, remote: null });
  });

  it.skipIf(WINDOWS)('is all null on dubious ownership (exit 128)', async () => {
    const bin = fakeGit('dubious', "echo \"fatal: detected dubious ownership in repository at '$PWD'\" >&2\nexit 128");
    expect(await read(workDir, { PATH: bin })).toEqual({ commit: null, branch: null, remote: null });
  });

  it.skipIf(WINDOWS)('is all null when git does not answer in time', async () => {
    const bin = fakeGit('slow', 'exec sleep 10');
    const started = Date.now();
    expect(await read(workDir, { PATH: bin }, 200)).toEqual({ commit: null, branch: null, remote: null });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it.skipIf(WINDOWS)('ignores unexpected output', async () => {
    const bin = fakeGit('garbage', 'echo "not a hash"');
    expect(await read(workDir, { PATH: bin })).toEqual({ commit: null, branch: null, remote: 'not a hash' });
    const multiline = fakeGit('multiline', 'printf "a\\nb\\n"');
    expect(await read(workDir, { PATH: multiline })).toEqual({ commit: null, branch: null, remote: null });
  });

  it.skipIf(WINDOWS)('runs read-only commands only, without locks or prompts', async () => {
    const log = path.join(workDir, 'calls.log');
    const bin = fakeGit('spy', `echo "$GIT_OPTIONAL_LOCKS $GIT_TERMINAL_PROMPT $*" >> '${log}'\nexit 1`);
    await read(workDir, { PATH: bin });
    const calls = execFileSync('sort', [log], { encoding: 'utf8' }).trim().split('\n');
    expect(calls).toEqual(['0 0 config --get remote.origin.url', '0 0 rev-parse --verify HEAD', '0 0 symbolic-ref --quiet HEAD']);
  });
});

describe('readLocalDirty', () => {
  const dirty = (cwd: string, outputs: string[] = [], overrides: Record<string, string | undefined> = {}, timeoutMs = 2000) =>
    readLocalDirty({ cwd, env: { ...env, ...overrides }, timeoutMs, outputs });

  /** A repository with one committed file, `tracked.txt`, and a `.gitignore` for `ignored/`. */
  function filesRepo(name: string): string {
    const { dir } = repo(name);
    writeFileSync(path.join(dir, 'tracked.txt'), 'one\n');
    writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '--quiet', '-m', 'files');
    return dir;
  }

  it('is false for a clean tree, and synchronous: the answer, not a promise', () => {
    expect(dirty(filesRepo('clean'))).toBe(false);
  });

  it('is true for a modified tracked file', () => {
    const dir = filesRepo('modified');
    writeFileSync(path.join(dir, 'tracked.txt'), 'two\n');
    expect(dirty(dir)).toBe(true);
  });

  it('is true for a staged change, even one the working tree no longer differs from', () => {
    const dir = filesRepo('staged');
    writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    git(dir, 'add', 'new.txt');
    expect(dirty(dir)).toBe(true);
  });

  it('is true for an untracked file, false for an ignored one', () => {
    const dir = filesRepo('untracked');
    mkdirSync(path.join(dir, 'ignored'));
    writeFileSync(path.join(dir, 'ignored', 'a.txt'), 'x\n');
    expect(dirty(dir)).toBe(false);
    writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    expect(dirty(dir)).toBe(true);
  });

  it("never counts the run's outputs, and counts the same files when they are not outputs", () => {
    const dir = filesRepo('outputs');
    const outputs = ['test-results', 'loupe-report', 'loupe-history', 'playwright-report'].map((name) => path.join(dir, name));
    for (const output of outputs) {
      mkdirSync(output);
      writeFileSync(path.join(output, 'file.txt'), 'x\n');
    }
    expect(dirty(dir, outputs)).toBe(false);
    // The control: without the exclusions, the same tree has changes.
    expect(dirty(dir)).toBe(true);
    expect(dirty(dir, outputs.slice(1))).toBe(true);
  });

  it('excludes an output file, and an output that does not exist yet costs nothing', () => {
    const dir = filesRepo('output-file');
    writeFileSync(path.join(dir, 'blob.zip'), 'x');
    expect(dirty(dir, [path.join(dir, 'blob.zip'), path.join(dir, 'not-yet', 'report')])).toBe(false);
  });

  it('reads an output name literally: a [ or * in it is not a pattern', () => {
    const dir = filesRepo('literal');
    for (const name of ['out[1]', 'out1', 'a*']) {
      mkdirSync(path.join(dir, name));
      writeFileSync(path.join(dir, name, 'f.txt'), 'x\n');
    }
    expect(dirty(dir, [path.join(dir, 'out[1]'), path.join(dir, 'a*')])).toBe(true);
    expect(dirty(dir, [path.join(dir, 'out[1]'), path.join(dir, 'a*'), path.join(dir, 'out1')])).toBe(false);
  });

  it('leaves out outputs outside the repository (git would refuse them), the top and the folders above it', () => {
    const dir = filesRepo('outside-outputs');
    const outside = path.join(workDir, 'outside-output');
    expect(dirty(dir, [outside, dir, workDir])).toBe(false);
    writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    // Excluding the top (or above) would hide every change.
    expect(dirty(dir, [outside, dir, workDir])).toBe(true);
  });

  it('reads the whole repository from a subfolder (monorepo package)', () => {
    const dir = filesRepo('monorepo-dirty');
    const pkg = path.join(dir, 'packages', 'e2e');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(dir, 'tracked.txt'), 'changed in a sibling package\n');
    expect(dirty(pkg, [path.join(pkg, 'test-results')])).toBe(true);
  });

  it('counts a submodule at another commit', () => {
    const sub = filesRepo('submodule-source');
    const dir = filesRepo('with-submodule');
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '--quiet', sub, 'sub');
    git(dir, 'commit', '--quiet', '-m', 'submodule');
    expect(dirty(dir)).toBe(false);
    git(path.join(dir, 'sub'), 'commit', '--quiet', '--allow-empty', '-m', 'moved');
    expect(dirty(dir)).toBe(true);
  });

  it('ignores the pathspec variables of the environment, which would make every tree look clean', () => {
    const dir = filesRepo('literal-variable');
    writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    expect(dirty(dir, [], { GIT_LITERAL_PATHSPECS: '1' })).toBe(true);
    expect(dirty(dir, [], { GIT_ICASE_PATHSPECS: '1', GIT_GLOB_PATHSPECS: '1' })).toBe(true);
  });

  it('never writes the index, even when its timestamps are stale', () => {
    const dir = filesRepo('stale-index');
    const index = path.join(dir, '.git', 'index');
    // Same content, a newer timestamp: a plain `git status` would refresh the index.
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(dir, 'tracked.txt'), later, later);
    const before = { bytes: readFileSync(index), mtime: statSync(index).mtimeMs };
    expect(dirty(dir)).toBe(false);
    expect(readFileSync(index).equals(before.bytes)).toBe(true);
    expect(statSync(index).mtimeMs).toBe(before.mtime);
    expect(existsSync(path.join(dir, '.git', 'index.lock'))).toBe(false);
  });

  it.skipIf(WINDOWS)('never runs a file system monitor hook', () => {
    const dir = filesRepo('fsmonitor');
    const marker = path.join(workDir, 'fsmonitor-ran');
    const hook = path.join(workDir, 'fsmonitor-hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(hook, 0o755);
    git(dir, 'config', 'core.fsmonitor', hook);
    expect(dirty(dir)).toBe(false);
    expect(existsSync(marker)).toBe(false);
    // The control: git's own status runs it.
    git(dir, 'status', '--porcelain');
    expect(existsSync(marker)).toBe(true);
  });

  it('is null outside a repository, for a missing folder, and without git', () => {
    const notRepo = path.join(workDir, 'not-a-repo-dirty');
    mkdirSync(notRepo);
    writeFileSync(path.join(notRepo, 'file.txt'), 'x\n');
    expect(dirty(notRepo)).toBeNull();
    expect(dirty(path.join(workDir, 'missing-dirty'))).toBeNull();
    const dir = filesRepo('no-git-dirty');
    writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    const emptyPath = path.join(workDir, 'empty-path-dirty');
    mkdirSync(emptyPath);
    expect(dirty(dir, [], { PATH: emptyPath, Path: emptyPath })).toBeNull();
  });

  it.skipIf(WINDOWS)('is null on dubious ownership (exit 128)', () => {
    const bin = fakeGit('dubious-dirty', "echo \"fatal: detected dubious ownership in repository at '$PWD'\" >&2\nexit 128");
    expect(dirty(workDir, [], { PATH: bin })).toBeNull();
  });

  it.skipIf(WINDOWS)('is null when status fails after the top was read', () => {
    // git writes its errors to stderr: a failed status prints nothing on stdout.
    const bin = fakeGit('status-fails', `case "$*" in *rev-parse*) echo '${workDir}';; *) echo 'fatal: no' >&2; exit 128;; esac`);
    expect(dirty(workDir, [], { PATH: bin })).toBeNull();
  });

  it.skipIf(WINDOWS)('is null when git does not answer in time, both commands together', () => {
    const slow = fakeGit('slow-dirty', 'exec sleep 10');
    let started = Date.now();
    expect(dirty(workDir, [], { PATH: slow }, 200)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
    // The first command takes most of the time: the second gets only what is left.
    const half = fakeGit('slow-status', `case "$*" in *rev-parse*) sleep 0.15; echo '${workDir}';; *) exec sleep 10;; esac`);
    started = Date.now();
    expect(dirty(workDir, [], { PATH: half }, 300)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.skipIf(WINDOWS)('reads only whether status printed anything: a single byte is a change', () => {
    const one = fakeGit('one-byte', `case "$*" in *rev-parse*) echo '${workDir}';; *) printf x;; esac`);
    expect(dirty(workDir, [], { PATH: one })).toBe(true);
    const none = fakeGit('no-byte', `case "$*" in *rev-parse*) echo '${workDir}';; *) exit 0;; esac`);
    expect(dirty(workDir, [], { PATH: none })).toBe(false);
  });

  it.skipIf(WINDOWS)('runs two read-only commands, without locks, prompts or file system monitor', () => {
    const log = path.join(workDir, 'dirty-calls.log');
    const bin = fakeGit('spy-dirty', `echo "$GIT_OPTIONAL_LOCKS $GIT_TERMINAL_PROMPT $*" >> '${log}'\ncase "$*" in *rev-parse*) echo '${workDir}';; esac`);
    dirty(workDir, [path.join(workDir, 'loupe-report')], { PATH: bin });
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      '0 0 -c core.fsmonitor=false rev-parse --show-toplevel',
      '0 0 -c core.fsmonitor=false status --porcelain=v1 -z --untracked-files=normal -- :(top) :(top,exclude,literal)loupe-report',
    ]);
  });
});

describe('outputPathspecs', () => {
  it('writes outputs below the top relative to it, with /, and leaves the others out', () => {
    const top = path.join(workDir, 'top');
    expect(
      outputPathspecs(top, [path.join(top, 'a', 'b'), path.join(top, 'c'), path.join(top, 'c'), top, workDir, path.join(workDir, 'top2'), path.join(workDir, 'other')]),
    ).toEqual([':(top,exclude,literal)a/b', ':(top,exclude,literal)c']);
  });

  it.skipIf(WINDOWS)('compares real paths: an output reached through a symbolic link is still below the top', () => {
    const top = path.join(workDir, 'real-top');
    mkdirSync(path.join(top, 'out'), { recursive: true });
    const link = path.join(workDir, 'link-top');
    execFileSync('ln', ['-s', top, link]);
    expect(outputPathspecs(top, [path.join(link, 'out'), path.join(link, 'later', 'report')])).toEqual([
      ':(top,exclude,literal)out',
      ':(top,exclude,literal)later/report',
    ]);
  });
});

describe('runOutputs', () => {
  const base = (configDir: string, cwd: string) => ({
    projectOutputDirs: [path.join(configDir, 'test-results')],
    outputFolder: path.join(configDir, 'loupe-report'),
    historyDir: path.join(configDir, 'loupe-history'),
    configDir,
    cwd,
    env: {},
  });

  it('holds the projects, report and history folders, and no other reporter', () => {
    const configDir = path.join(workDir, 'outputs-config');
    expect(runOutputs({ ...base(configDir, workDir), reporters: [['list'], ['json', { outputFile: 'r.json' }], ['./custom.ts', {}]] })).toEqual([
      path.join(configDir, 'test-results'),
      path.join(configDir, 'loupe-report'),
      path.join(configDir, 'loupe-history'),
    ]);
  });

  it('places the default html and blob folders as Playwright does: next to the nearest package.json', () => {
    const project = path.join(workDir, 'outputs-package');
    const configDir = path.join(project, 'e2e');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(path.join(project, 'package.json'), '{}');
    const outputs = runOutputs({ ...base(configDir, workDir), reporters: [['html'], ['blob', {}]] });
    expect(outputs.slice(3)).toEqual([path.join(project, 'playwright-report'), path.join(project, 'blob-report')]);
  });

  it('places them in the working directory without a package.json', () => {
    const configDir = path.join(workDir, 'outputs-no-package');
    const cwd = path.join(workDir, 'outputs-cwd');
    const outputs = runOutputs({ ...base(configDir, cwd), reporters: [['html'], ['blob']] });
    expect(outputs.slice(3)).toEqual([path.join(cwd, 'playwright-report'), path.join(cwd, 'blob-report')]);
  });

  it('takes the options, relative to the config, then the variables, relative to the working directory', () => {
    const configDir = path.join(workDir, 'outputs-options');
    const cwd = path.join(workDir, 'outputs-options-cwd');
    const reporters: Array<[string, unknown]> = [['html', { outputFolder: 'html-out' }], ['blob', { outputDir: 'blob-out' }]];
    expect(runOutputs({ ...base(configDir, cwd), reporters }).slice(3)).toEqual([path.join(configDir, 'html-out'), path.join(configDir, 'blob-out')]);
    const env = { PLAYWRIGHT_HTML_OUTPUT_DIR: 'h', PLAYWRIGHT_BLOB_OUTPUT_DIR: 'b' };
    expect(runOutputs({ ...base(configDir, cwd), env, reporters }).slice(3)).toEqual([path.join(cwd, 'h'), path.join(cwd, 'b')]);
    expect(runOutputs({ ...base(configDir, cwd), env: { PLAYWRIGHT_HTML_REPORT: 'old' }, reporters: [['html']] }).slice(3)).toEqual([path.join(cwd, 'old')]);
    // A blob output file wins over its folder, as in Playwright.
    expect(runOutputs({ ...base(configDir, cwd), reporters: [['blob', { outputDir: 'd', outputFile: 'one.zip' }]] }).slice(3)).toEqual([path.join(configDir, 'one.zip')]);
    expect(runOutputs({ ...base(configDir, cwd), env: { PLAYWRIGHT_BLOB_OUTPUT_FILE: 'env.zip' }, reporters: [['blob', { outputFile: 'one.zip' }]] }).slice(3)).toEqual([path.join(cwd, 'env.zip')]);
  });
});
