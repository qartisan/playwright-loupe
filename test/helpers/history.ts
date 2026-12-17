import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { runFileName, streamHash } from '../../src/core/history/runFile.js';
import { sealSelection } from '../../src/core/selection.js';
import type { HistoryRun, HistoryRunFile, RunNotes } from '../../src/schema/history-v1.js';
import type { Selection } from '../../src/schema/v2.js';

/** The embed options of a run without a notes file. */
export const NO_NOTES = { notes: new Map<string, RunNotes>() as ReadonlyMap<string, RunNotes>, notesFile: 'absent' as const, notesPath: 'loupe.notes.json' as string | null };

/**
 * A sealed selection (masked with nothing, with its id): by default the one of a plain `playwright test` with
 * `playwright.config.ts`, which `makeRunFile` writes; `overrides` change it before its id is computed.
 */
export function makeSelection(overrides: Partial<Omit<Selection, 'id'>> = {}): Selection {
  const plain: Selection = {
    id: null,
    source: 'command',
    projects: null,
    noDeps: false,
    grep: [],
    grepInvert: [],
    files: [],
    testList: null,
    testListInvert: null,
    browser: null,
    repeatEach: null,
    shard: null,
    config: 'playwright.config.ts',
    unknownOptions: [],
    script: null,
    notComparable: [],
  };
  return sealSelection({ ...plain, ...overrides }, (text) => text);
}

/** The selection of a plain `playwright test`: the default of `makeRunFile`. */
export const PLAIN_SELECTION = makeSelection();

/** A valid run file of one passed test; `run` overrides the run metadata. */
export function makeRunFile(run: Partial<HistoryRun> = {}, tests: HistoryRunFile['tests'] = [{ id: 't1', t: ['p', 'a.spec.ts', 'passes'], o: 'P', d: 5 }]): HistoryRunFile {
  return {
    historyVersion: 1,
    signatureVersion: 6,
    loupeVersion: '0.4.0',
    playwrightVersion: '1.64.1',
    run: {
      id: 'run-1',
      reportRunId: '00000000-0000-4000-8000-000000000000',
      startedAt: '2026-11-10T10:00:00.000Z',
      durationMs: 1,
      status: 'passed',
      origin: 'local',
      environment: 'default',
      stream: { environment: 'default', origin: 'local' },
      scope: 'full',
      scopeReasons: [],
      selection: PLAIN_SELECTION,
      merged: false,
      excluded: null,
      ciProvider: null,
      git: { commit: null, branch: null },
      stats: { total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0 },
      projects: [{ name: 'p', retries: 0 }],
      errors: [],
      ...run,
    },
    tests,
  };
}

/**
 * Writes a run file under `<dir>/runs/` with its real name, gzipped as Loupe
 * writes it. A string `content` is gzipped instead of the file (a corrupt or
 * newer JSON); a Buffer is written as it is (a file that does not decompress).
 * Returns the name.
 */
export function putRunFile(dir: string, file: HistoryRunFile, content?: string | Buffer): string {
  const name = runFileName(file.run.startedAt, streamHash(file.run.stream), file.run.id);
  mkdirSync(path.join(dir, 'runs'), { recursive: true });
  writeFileSync(path.join(dir, 'runs', name), Buffer.isBuffer(content) ? content : gzipSync(content ?? JSON.stringify(file)));
  return name;
}

/** The JSON text of a run file on disk, decompressed. */
export function readRunFile(file: string): string {
  return gunzipSync(readFileSync(file)).toString('utf8');
}

/** An ISO date `days` days before `now`. */
export function daysAgo(now: number, days: number): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}
