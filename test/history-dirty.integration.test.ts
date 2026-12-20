import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { EmbeddedHistory, HistoryRunFile } from '../src/schema/history-v1.js';
import { assertBuilt } from './helpers/fixtures.js';
import { ISOLATED_GIT, NO_CI } from './helpers/git.js';
import { readRunFile } from './helpers/history.js';
import { freshFolder, playwright } from './helpers/runs.js';

/**
 * `run.git.dirty` in the history, through real runs of the git fixture against a scratch repository (git pointed at
 * it with GIT_DIR and GIT_WORK_TREE, as in test/git.integration.test.ts): each run file records it, the next report
 * embeds it for past runs, and a run file without it (written before Loupe recorded it) reads as unknown.
 */
describe('uncommitted changes in the history', () => {
  let repo: string;
  let history: string;
  const reports: string[] = [];
  /** Run files by the report's run id, read after each run (a later step rewrites the first one). */
  const files: Record<string, HistoryRunFile> = {};

  const runFiles = (): HistoryRunFile[] => readdirSync(path.join(history, 'runs')).map((name) => JSON.parse(readRunFile(path.join(history, 'runs', name))) as HistoryRunFile);
  const block = (folder: string): EmbeddedHistory => {
    const html = readFileSync(path.join(folder, 'index.html'), 'utf8');
    return JSON.parse(/<script id="loupe-history" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1] ?? 'null') as EmbeddedHistory;
  };
  const run = (): { reportId: string; dirty: boolean | null } => {
    const result = playwright(['test', '--config', 'fixtures/git.config.ts'], {
      ...NO_CI,
      ...ISOLATED_GIT,
      GIT_DIR: path.join(repo, '.git'),
      GIT_WORK_TREE: repo,
      LOUPE_HISTORY: 'on',
      LOUPE_HISTORY_DIR: history,
    });
    const report = result.readReport();
    expect(result.status, result.output).toBe(0);
    expect(result.output).not.toContain('Loupe: history');
    reports.push(result.report);
    for (const file of runFiles()) files[file.run.reportRunId] ??= file;
    return { reportId: report.run.id, dirty: report.run.git.dirty };
  };

  let clean: { reportId: string; dirty: boolean | null };
  let dirty: { reportId: string; dirty: boolean | null };
  let third: { reportId: string; dirty: boolean | null };

  beforeAll(() => {
    assertBuilt();
    const work = freshFolder('history-dirty');
    repo = path.join(work, 'repo');
    history = path.join(work, 'loupe-history');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Loupe Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, env: { ...process.env, ...ISOLATED_GIT }, encoding: 'utf8' });
    git('init', '--quiet', '--initial-branch=main');
    writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'first');

    clean = run();
    writeFileSync(path.join(repo, 'tracked.txt'), 'two\n');
    dirty = run();
    // The first run's file as Loupe wrote it before it recorded uncommitted changes: the key removed, nothing else.
    const name = readdirSync(path.join(history, 'runs')).find((file) => (JSON.parse(readRunFile(path.join(history, 'runs', file))) as HistoryRunFile).run.reportRunId === clean.reportId);
    if (name === undefined) throw new Error('the first run file is missing');
    const old = JSON.parse(readRunFile(path.join(history, 'runs', name))) as HistoryRunFile;
    delete old.run.git.dirty;
    writeFileSync(path.join(history, 'runs', name), gzipSync(JSON.stringify(old)));
    third = run();
  }, 180_000);

  it('records in each run file what its report says, the key present only when known', () => {
    expect([clean.dirty, dirty.dirty, third.dirty]).toEqual([false, true, true]);
    expect(files[clean.reportId]?.run.git.dirty).toBe(false);
    expect(files[dirty.reportId]?.run.git.dirty).toBe(true);
    expect(files[third.reportId]?.run.git.dirty).toBe(true);
    expect(Object.keys(files[dirty.reportId]?.run.git ?? {})).toEqual(['commit', 'branch', 'dirty']);
  });

  it('embeds it for the past runs of the next report', () => {
    const embedded = block(reports[1] as string);
    expect(embedded.runs.map((entry) => [entry.reportRunId, entry.dirty])).toEqual([[clean.reportId, false]]);
  });

  it('embeds nothing for a run file without it: unknown, never false', () => {
    const embedded = block(reports[2] as string);
    const byReport = new Map(embedded.runs.map((entry) => [entry.reportRunId, entry]));
    expect(byReport.size).toBe(2);
    expect(byReport.get(clean.reportId)).not.toHaveProperty('dirty');
    expect(byReport.get(dirty.reportId)?.dirty).toBe(true);
  });
});
