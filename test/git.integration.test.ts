import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sanitizeRemote } from '../src/core/metadata.js';
import type { LoupeReport } from '../src/schema/v2.js';
import { ROOT, assertBuilt } from './helpers/fixtures.js';
import { freshFolder, playwright } from './helpers/runs.js';
import { ISOLATED_GIT, NO_CI } from './helpers/git.js';
import { schemaErrors } from './helpers/schema.js';

const GIT_CONFIG = 'fixtures/git.config.ts';
/** A commit that is not the local HEAD. */
const OTHER_COMMIT = '0123456789abcdef0123456789abcdef01234567';

const NOTHING = { commit: null, branch: null, remote: null, dirty: null };

/** Output of a git command in this repository, null when it fails. */
function gitOutput(...args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

describe('sources of run.git in a real run', () => {
  /**
   * What Loupe's own reads should find in this checkout (all null outside a repository). Whether it has
   * uncommitted changes depends on the moment (a part under review, a CI checkout): any boolean, when it has a commit.
   */
  let local: Omit<LoupeReport['run']['git'], 'dirty'> & { dirty: unknown };

  /** Runs the git fixture suite (or lists it) and returns its report; every report must validate against the schema. */
  function run(name: string, env: Record<string, string>, list = false): LoupeReport {
    const result = playwright(['test', '--config', GIT_CONFIG, ...(list ? ['--list'] : [])], { ...NO_CI, ...env });
    const report = result.readReport();
    expect(result.status).toBe(0);
    expect(schemaErrors(report)).toEqual([]);
    return report;
  }

  beforeAll(() => {
    assertBuilt();
    const ref = gitOutput('symbolic-ref', '--quiet', 'HEAD');
    const remote = gitOutput('config', '--get', 'remote.origin.url');
    const commit = gitOutput('rev-parse', '--verify', 'HEAD');
    local = {
      commit,
      branch: ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null,
      remote: remote === null ? null : sanitizeRemote(remote),
      dirty: commit === null ? null : expect.any(Boolean),
    };
  });

  it('reads commit, branch and remote from the local repository by default', () => {
    expect(run('default', {}).run.git).toEqual(local);
  }, 120_000);

  it("keeps Playwright's metadata first, and takes nothing local when HEAD is another commit", () => {
    expect(run('other-commit', { LOUPE_FIXTURE_GIT_COMMIT: OTHER_COMMIT }).run.git).toEqual({ ...NOTHING, commit: OTHER_COMMIT });
  }, 120_000);

  it('LOUPE_GIT_LOCAL=0 with a commit in the metadata: the commit stays, branch and remote are null', () => {
    const report = run('off-metadata', { LOUPE_GIT_LOCAL: '0', LOUPE_FIXTURE_GIT_COMMIT: OTHER_COMMIT });
    expect(report.run.git).toEqual({ ...NOTHING, commit: OTHER_COMMIT });
  }, 120_000);

  it("LOUPE_GIT_LOCAL=0 with Playwright's captureGitInfo: its commit and branch stay, the remote is null", () => {
    const report = run('off-capture', { LOUPE_GIT_LOCAL: '0', LOUPE_FIXTURE_CAPTURE_GIT: 'commit' });
    // Playwright reads the branch itself; Loupe ignores its "HEAD" on a detached checkout.
    expect(report.run.git).toEqual({ ...local, remote: null, dirty: null });
  }, 120_000);

  it('LOUPE_GIT_LOCAL=0 with captureGitInfo off: nothing is recorded', () => {
    expect(run('off', { LOUPE_GIT_LOCAL: '0' }).run.git).toEqual(NOTHING);
  }, 120_000);

  it.each([
    ['1', true],
    ['true', true],
    ['0', false],
    ['false', false],
  ])('accepts LOUPE_GIT_LOCAL=%s', (value, reads) => {
    expect(run(`list-${value}`, { LOUPE_GIT_LOCAL: value }, true).run.git).toEqual(reads ? local : NOTHING);
  }, 120_000);

  // `merge-reports` is detected through Playwright's internal `_mode` reporter
  // option: without it, a merged report would take this checkout's HEAD.
  it('takes no local commit in a report written by merge-reports', (context) => {
    if (local.commit === null) context.skip('not in a git checkout: a local commit could not show');
    const blobFolder = freshFolder('blob');
    const blob = playwright(['test', '--config', GIT_CONFIG, '--reporter', 'blob'], { ...NO_CI, PLAYWRIGHT_BLOB_OUTPUT_DIR: blobFolder });
    const zips = existsSync(blobFolder) ? readdirSync(blobFolder).filter((file) => file.endsWith('.zip')) : [];
    if (zips.length === 0) throw new Error(`No blob produced (exit code ${blob.status}).\n${blob.output}`);
    const blobs = freshFolder('blobs');
    mkdirSync(blobs);
    for (const zip of zips) copyFileSync(path.join(blobFolder, zip), path.join(blobs, zip));

    const merge = playwright(['merge-reports', '--config', GIT_CONFIG, blobs], NO_CI);
    const report = merge.readReport();
    expect(merge.status, merge.output).toBe(0);
    expect(schemaErrors(report)).toEqual([]);
    expect(report.run.git).toEqual(NOTHING);
  }, 120_000);

  it('stops the run on any other LOUPE_GIT_LOCAL value', () => {
    const result = playwright(['test', '--config', GIT_CONFIG, '--list'], { LOUPE_GIT_LOCAL: 'yes' });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('Loupe: invalid configuration.');
    expect(result.output).toContain('LOUPE_GIT_LOCAL must be one of "true", "false", "1", "0", got "yes"');
    expect(existsSync(result.report)).toBe(false);
  }, 120_000);
});

/**
 * `run.git.dirty` in real runs, against a scratch repository: this checkout's own state depends on the moment.
 * git is pointed at it with GIT_DIR and GIT_WORK_TREE, which Loupe passes on to git, so the fixture suite stays where
 * it is. Its report, output and history folders are inside the scratch tree, unignored: only Loupe's exclusions keep
 * them from counting.
 */
describe('uncommitted changes in a real run', () => {
  /** A scratch repository with one committed file and no .gitignore, and the folders a run of it writes. */
  function scratch(name: string) {
    const dir = freshFolder(name);
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Loupe Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, env: { ...process.env, ...ISOLATED_GIT }, encoding: 'utf8' }).trim();
    git('init', '--quiet', '--initial-branch=main');
    writeFileSync(path.join(dir, 'tracked.txt'), 'one\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'first');
    // An existing history folder: Loupe writes its `.gitignore` only when it creates the folder.
    const history = path.join(dir, 'loupe-history');
    mkdirSync(history);
    writeFileSync(path.join(history, 'kept.txt'), 'x\n');
    const env = { ...NO_CI, ...ISOLATED_GIT, GIT_DIR: path.join(dir, '.git'), GIT_WORK_TREE: dir, LOUPE_HISTORY: 'on', LOUPE_HISTORY_DIR: history };
    const folders = { report: path.join(dir, 'loupe-report'), results: path.join(dir, 'test-results') };
    const runIt = (extra: Record<string, string> = {}) => {
      const result = playwright(['test', '--config', GIT_CONFIG], { ...env, ...extra }, folders);
      const report = result.readReport();
      expect(result.status, result.output).toBe(0);
      expect(schemaErrors(report)).toEqual([]);
      return report;
    };
    return { dir, head: git('rev-parse', 'HEAD'), git, run: runIt };
  }

  beforeAll(() => {
    assertBuilt();
  });

  it("is false in a clean repository, run after run: the run's own outputs never count", () => {
    const repo = scratch('clean');
    const first = repo.run();
    expect(first.run.git).toEqual({ commit: repo.head, branch: 'main', remote: null, dirty: false });
    // The report, output and history folders of the first run are now in the tree, untracked and unignored.
    expect(repo.git('status', '--porcelain', '--untracked-files=all')).not.toBe('');
    expect(repo.run().run.git.dirty).toBe(false);
  }, 120_000);

  it('is true after a modification, and with an untracked file', () => {
    const modified = scratch('modified');
    writeFileSync(path.join(modified.dir, 'tracked.txt'), 'two\n');
    expect(modified.run().run.git.dirty).toBe(true);
    const untracked = scratch('untracked');
    writeFileSync(path.join(untracked.dir, 'new.spec.ts'), '// not committed\n');
    expect(untracked.run().run.git.dirty).toBe(true);
  }, 120_000);

  it('is read at the start of the run: a file a test writes counts only from the next run', () => {
    const repo = scratch('written-by-a-test');
    const file = path.join(repo.dir, 'written.txt');
    expect(repo.run({ LOUPE_FIXTURE_WRITE_FILE: file }).run.git.dirty).toBe(false);
    // The control: the test did write it, and a run that starts with it there sees it.
    expect(existsSync(file)).toBe(true);
    expect(repo.run().run.git.dirty).toBe(true);
  }, 120_000);

  it('is null outside a repository, without git on the path, and with the local read off', () => {
    const repo = scratch('null-cases');
    writeFileSync(path.join(repo.dir, 'new.txt'), 'x\n');
    // From the config's folder, git finds no repository below ROOT.
    const outside = playwright(['test', '--config', GIT_CONFIG], { ...NO_CI, GIT_CEILING_DIRECTORIES: ROOT });
    expect(outside.status, outside.output).toBe(0);
    expect(outside.readReport().run.git).toEqual(NOTHING);
    const emptyPath = freshFolder('empty-path');
    mkdirSync(emptyPath, { recursive: true });
    expect(repo.run({ PATH: emptyPath, Path: emptyPath }).run.git).toEqual(NOTHING);
    expect(repo.run({ LOUPE_GIT_LOCAL: '0' }).run.git).toEqual(NOTHING);
  }, 120_000);

  it('is null when the commit of the report is not the local HEAD', () => {
    const repo = scratch('other-commit');
    writeFileSync(path.join(repo.dir, 'new.txt'), 'x\n');
    expect(repo.run({ LOUPE_FIXTURE_GIT_COMMIT: OTHER_COMMIT }).run.git).toEqual({ ...NOTHING, commit: OTHER_COMMIT });
  }, 120_000);
});
