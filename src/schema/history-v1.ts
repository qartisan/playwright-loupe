/**
 * Loupe run history — run file, history version 1. This file is the source of
 * truth for the second public contract of Loupe: the files written under
 * `<history dir>/runs/`. It is independent from the report's `schemaVersion`.
 *
 * Adding an optional key that older readers can ignore keeps
 * `historyVersion`; any other change of shape or meaning needs a new version,
 * and readers keep a reader for every older one.
 *
 * Written minified, gzipped, one file per run: `runs/<startedAt>-<stream hash>-<run id>.json.gz`.
 * The stream hash names the stream (`stream`) in 8 hex characters, so readers
 * pick a stream's runs from file names alone.
 * Kept free of Node imports so the renderer can import it too.
 */

import type { NotesFileStatus } from './notes-v1.js';
import type { Selection } from './v2.js';

export const HISTORY_VERSION = 1;

/** Where a run comes from. `ide`: the VS Code extension, UI mode or watch mode. */
export const ORIGINS = ['local', 'ci', 'ide'] as const;
export type Origin = (typeof ORIGINS)[number];

/** What a stream key can be made of. */
export const STREAM_KEY_PARTS = ['environment', 'origin', 'branch'] as const;
export type StreamKeyPart = (typeof STREAM_KEY_PARTS)[number];

/** Environment written when none is configured (`environment`, `LOUPE_ENV`). */
export const DEFAULT_ENVIRONMENT = 'default';

/** Outcome codes (`HistoryTest.o`): passed, failed, flaky, skipped. */
export const OUTCOME_CODES = { passed: 'P', failed: 'F', flaky: 'K', skipped: 'S' } as const;
/** Attempt status codes (`HistoryTest.a`): passed, failed, timed out, skipped, interrupted. */
export const ATTEMPT_CODES = { passed: 'P', failed: 'F', timedOut: 'T', skipped: 'S', interrupted: 'I' } as const;

export type OutcomeCode = (typeof OUTCOME_CODES)[keyof typeof OUTCOME_CODES];

export interface HistoryRunFile {
  historyVersion: 1;
  /** Version of the error signature algorithm; entries of different versions are never compared. */
  signatureVersion: number;
  loupeVersion: string;
  playwrightVersion: string;
  run: HistoryRun;
  tests: HistoryTest[];
}

export interface HistoryRun {
  /** `<ci provider>-<ci run id>-<content hash>`, `merge-<content hash>`, or a random UUID. The key of later notes and exclusions. */
  id: string;
  /** The `run.id` of the report written by the same run (a random UUID): the link to that report. */
  reportRunId: string;
  /** ISO 8601; the earliest shard's start for a merged run. */
  startedAt: string;
  durationMs: number;
  /** Same values as the report's `run.status`. */
  status: string;
  origin: Origin;
  /** `environment` / `LOUPE_ENV`, `default` when unset. */
  environment: string;
  /** The parts of the configured stream key, in the configured order. A branch that is not known is null. */
  stream: Partial<Record<StreamKeyPart, string | null>>;
  scope: 'full' | 'partial';
  scopeReasons: string[];
  /**
   * What chose the tests of the run, as the report's `run.selection` (report schema 2), masked when written. Two runs
   * of a stream are compared at run level only when their selections have the same id. Absent from files written
   * before it existed: such a run is never compared at run level, and still counts at test level.
   */
  selection?: HistorySelection;
  /** Written by `merge-reports`. */
  merged: boolean;
  /** Set at launch with `LOUPE_EXCLUDE`. `cut`: the reason was cut (and ends with `…`), written only then. */
  excluded: { reason: string; cut?: true } | null;
  ciProvider: string | null;
  /**
   * As the report's `run.git`, without the remote. `dirty`: whether the working tree had uncommitted changes, written
   * only when known. Absent (files written before it existed, or unknown) reads as null.
   */
  git: { commit: string | null; branch: string | null; dirty?: boolean | null };
  stats: { total: number; passed: number; failed: number; flaky: number; skipped: number };
  projects: Array<{ name: string; retries: number }>;
  /** Errors outside tests. */
  errors: HistoryError[];
}

/**
 * The selection of a run file: the shape of `Selection` in report schema 2. This history version keeps it, whatever
 * later report schemas do.
 */
export type HistorySelection = Selection;

export interface HistoryError {
  sig: string;
  cat: string | null;
  /** Extract of the message: its first lines, about 300 characters. */
  x: string;
  /** The extract is shorter than the message: written only then. */
  xc?: true;
  /** `file:line:column`, null when unknown. */
  at: string | null;
}

export interface HistoryTest {
  /** The report's test id. */
  id: string;
  /** `repeatEachIndex`, only when not 0. */
  r?: number;
  /** Label: project, file, describe titles, test title. */
  t: string[];
  /** Outcome code. */
  o: OutcomeCode;
  /** Duration of all attempts, in ms. */
  d: number;
  /** One status code per attempt; omitted for a single attempt that passed (or was skipped, for a skipped test). */
  a?: string;
  /** Failed attempts (those that did not end as expected), including the failed attempts of a flaky test. */
  f?: HistoryFailure[];
}

export interface HistoryFailure {
  /** Attempt index. */
  i: number;
  /** Signatures of the attempt's errors; empty when it failed without an error (an unexpected pass of `test.fail()`). */
  sig: string[];
  /** Category, extract and location of the attempt's first error, when it has one. */
  cat?: string | null;
  x?: string;
  /** The extract is shorter than the message: written only then. */
  xc?: true;
  at?: string | null;
}

/**
 * The history embedded in `index.html` (`<script id="loupe-history">`), derived
 * from the runs read at the start of a run, never from the run itself. Not in
 * `report.json`: the report data contract is unchanged. `null` when there is
 * no history (off, empty, or not derived).
 *
 * Compact: statuses are one character per test and run, aligned with the
 * report's tests, so no test id is repeated; signatures are indexes into one
 * dictionary.
 */
export const EMBEDDED_HISTORY_VERSION = 1;

/** Status of a test in a run of the window: an outcome code, or `-` when the run has no result for it. */
export const NO_RESULT = '-';

export interface EmbeddedHistory {
  v: typeof EMBEDDED_HISTORY_VERSION;
  /**
   * `history.include`: whether runs of another selection, never comparable or without a selection, excluded and `ide`
   * runs count in run-level statistics.
   */
  include: 'full' | 'all';
  /** The signature version of the current run; a run of another version has `sameSignatures: false`. */
  signatureVersion: number;
  /** The stream of the current run. */
  stream: HistoryRun['stream'];
  /**
   * What the report does not say about the current run and the statistics
   * need: its origin (the stream holds it only when the key has `origin`)
   * and its exclusion reason (`LOUPE_EXCLUDE`, masked), null when not excluded.
   */
  current: {
    origin: Origin;
    excluded: string | null;
    /**
     * The history run id of the current run, as its run file is named: the key of an entry of
     * loupe.notes.json. Null when the run is not recorded (a shard writing a blob, a run where no test ran).
     */
    id: string | null;
  } & RunNotes;
  /** What the run knew of loupe.notes.json: `absent`, `read`, `invalid` (its entries ignored), `off`. */
  notesFile: NotesFileStatus;
  /**
   * The notes file, relative to the Playwright config's folder with `/` separators, masked; the bare file name when
   * it has no relative form to show (another drive), or when the segments the relative path reveals enter a home
   * directory from above it or hold a `redact.env` value. A repository under the home keeps its relative paths.
   * Never absolute. Null with `history.notes: false` (`notesFile: 'off'`).
   */
  notesPath: string | null;
  /**
   * Run files of the stream's window that could not be used: written by a
   * newer Loupe (another `historyVersion`), corrupt, or unreadable. The
   * window is that much shorter. When every file is skipped, the block is
   * embedded with no run rather than null, so the report can say why.
   */
  skipped: number;
  /** The runs of the window, oldest first: run `k` is column `k` of `cells`. */
  runs: EmbeddedRun[];
  /**
   * The distinct selections of the runs of the window, each once, in the order of their first run: `EmbeddedRun.sel`
   * is an index into it. The script label and the reasons never to compare are per run (`script`, `nc`).
   */
  selections: EmbeddedSelection[];
  /**
   * One character per test of the report (in `tests` order) and run of the
   * window: `cells[test * runs.length + run]`. Outcome codes, `-` for no result.
   */
  cells: string;
  /**
   * For each test failing in the window: `[test, sig, sig, ...]`, one index into
   * `signatures` per F or K cell, in run order; -1 when the cell has no signature
   * to compare (no error, or a run of another signature version).
   */
  failures: number[][];
  /**
   * The attempts of every F or K cell, in the order of `failures` (test by
   * test, then run by run), separated by spaces: `FF FP TF`.
   */
  failureAttempts: string;
  /**
   * Attempts of the other cells, when they are not implied by the code (a
   * single P for P, S for S): `[test, run, attempts]`. Rare: an expected
   * failure (`test.fail()`), a pass after a retry of another kind.
   */
  attempts: Array<[test: number, run: number, attempts: string]>;
  /**
   * One entry per distinct signature of the window's failures, `[category,
   * extract]`, most recently seen first; the signature itself is not embedded
   * (the index into this list tells identical errors apart). Only the first
   * `EMBEDDED_EXTRACTS` have their extract; the others have `null`. A third
   * element, `true`, when the extract is shorter than the message (`xc` of the
   * run file it comes from); omitted otherwise, and for a run file without `xc`.
   */
  signatures: Array<[category: string | null, extract: string | null, cut?: true]>;
  /** The newest run of every other stream, newest first. */
  others: EmbeddedOtherRun[];
  /** What the byte budget left out of the block; omitted when nothing was. */
  trimmed?: Trimmed;
}

/**
 * What the byte budget of the block (the larger of 40,000 bytes and 8 per test of the report, gzip) left out,
 * in this order: extracts, then the signatures of past runs, then other streams, then the oldest runs. Each key
 * only when that part was cut. Nothing left out is anywhere else in the block.
 */
export interface Trimmed {
  /**
   * Extracts kept, the first entries of `signatures` (the most recently seen); the later ones have none. Omitted
   * when no entry lost its extract to the budget, as when every signature was left out.
   */
  extracts?: number;
  /**
   * The runs of the window that started before this date have no signature (every failure is -1) and give no
   * entry to `signatures`; the start of the current run when no run of the window keeps its signatures.
   */
  signaturesBefore?: string;
  /** Other streams left out, the oldest: `others` holds the newest ones. */
  streams?: number;
  /** The oldest runs of the window left out: `runs` holds the newest ones. */
  runs?: number;
}

/** Distinct signatures embedded with their extract, at most. */
export const EMBEDDED_EXTRACTS = 300;

/**
 * What loupe.notes.json says about a run, masked like the report (`redact.env`, home directory), then cut.
 * Each key is omitted when the file has nothing for the run.
 */
export interface RunNotes {
  /** The exclusion reason from the file (200 characters at most), next to `excluded`, the launch one. */
  notesExcluded?: string;
  /** The note (300 characters at most). */
  note?: string;
}

export interface EmbeddedRun extends RunNotes {
  id: string;
  reportRunId: string;
  startedAt: string;
  durationMs: number;
  status: string;
  origin: Origin;
  scope: 'full' | 'partial';
  /** Why the run is partial (`grep`, `project`, …), as `HistoryRun.scopeReasons`; empty for a full run. */
  scopeReasons: string[];
  /** The exclusion reason given at launch (`LOUPE_EXCLUDE`), null when there is none. */
  excluded: string | null;
  commit: string | null;
  branch: string | null;
  /** Whether the run's working tree had uncommitted changes; only when known. */
  dirty?: boolean;
  stats: HistoryRun['stats'];
  /** The retries of each project of the run: `[name, retries]`, as `HistoryRun.projects`. */
  projects: Array<[name: string, retries: number]>;
  /** False when the run has another signature version: its statuses compare, its signatures do not. */
  sameSignatures: boolean;
  /** Index of the run's selection in `selections`; null for a run file written without one, never compared at run level. */
  sel: number | null;
  /** The selection's npm script label (`Selection.script`); only when it has one. */
  script?: string;
  /** Why the run is never compared at run level (`Selection.notComparable`); only when there is a reason. */
  nc?: string[];
}

/** A selection of the window, as the run files hold it, without what is per run. */
export type EmbeddedSelection = Omit<Selection, 'script' | 'notComparable'>;

export interface EmbeddedOtherRun {
  stream: HistoryRun['stream'];
  id: string;
  startedAt: string;
  /** One character per test of the report, as a column of `cells`. */
  cells: string;
}
