import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from './helpers/fixtures.js';

/**
 * The folder guards of scripts/ci-order.sh, which removes its copy folder
 * before copying: an earlier copy is replaced, anything else that is not
 * empty, or inside a git repository, is refused. CI_ORDER_COPY_ONLY stops it
 * once the copy is made. The script needs GNU coreutils: Linux only.
 */
const SCRIPT = path.join(ROOT, 'scripts', 'ci-order.sh');

function ciOrder(dest: string): { status: number | null; output: string } {
  const result = spawnSync('bash', [SCRIPT, dest], { env: { ...process.env, CI_ORDER_COPY_ONLY: '1' }, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

/** Git without the user's config mattering: identity on the command, no signing, no hooks. */
function git(cwd: string, ...args: string[]): void {
  const local = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  const result = spawnSync('git', [...local, ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}

describe.runIf(process.platform === 'linux')('scripts/ci-order.sh, its copy folder', () => {
  let work: string;

  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'loupe-ci-order-test-'));
  });

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('is made when absent, then replaced when it is an earlier copy', () => {
    const dest = path.join(work, 'copy');
    const first = ciOrder(dest);
    expect(first.status, first.output).toBe(0);
    expect(existsSync(path.join(dest, '.ci-order'))).toBe(true);
    expect(existsSync(path.join(dest, 'scripts', 'ci-order.sh'))).toBe(true);
    // A file the next copy does not hold: replacing the copy removes it.
    writeFileSync(path.join(dest, 'stale.txt'), 'stale');
    const second = ciOrder(dest);
    expect(second.status, second.output).toBe(0);
    expect(existsSync(path.join(dest, 'stale.txt'))).toBe(false);
    expect(existsSync(path.join(dest, '.ci-order'))).toBe(true);
  }, 120_000);

  it('is refused inside a git repository, with or without the marker', () => {
    const repo = path.join(work, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    for (const [name, marker] of [['plain', false], ['marked', true]] as const) {
      const dest = path.join(repo, name);
      mkdirSync(dest);
      writeFileSync(path.join(dest, 'keep.txt'), 'keep');
      if (marker) writeFileSync(path.join(dest, '.ci-order'), '');
      const result = ciOrder(dest);
      expect(result.status, result.output).toBe(1);
      expect(result.output).toContain('is inside a git repository');
      expect(existsSync(path.join(dest, 'keep.txt')), name).toBe(true);
    }
    // A new folder inside it as well.
    expect(ciOrder(path.join(repo, 'absent')).output).toContain('is inside a git repository');
  });

  it('is refused when it is a repository with the marker that ci-order did not make', () => {
    const dest = path.join(work, 'other-repo');
    mkdirSync(dest);
    writeFileSync(path.join(dest, '.ci-order'), '');
    writeFileSync(path.join(dest, 'keep.txt'), 'keep');
    git(dest, 'init', '-q');
    git(dest, 'add', '-A');
    git(dest, 'commit', '-q', '-m', 'real work');
    const result = ciOrder(dest);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('is inside a git repository');
    expect(existsSync(path.join(dest, 'keep.txt'))).toBe(true);
  });

  it('is refused when not empty and not made by ci-order, and inside the repository', () => {
    const dest = path.join(work, 'full');
    mkdirSync(dest);
    writeFileSync(path.join(dest, 'keep.txt'), 'keep');
    expect(ciOrder(dest).output).toContain('is not empty and was not made by ci-order');
    expect(existsSync(path.join(dest, 'keep.txt'))).toBe(true);
    expect(ciOrder(path.join(ROOT, 'ci-order-inside')).output).toContain('is inside the repository');
  });
});
