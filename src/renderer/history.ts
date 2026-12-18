import type { EmbeddedHistory, HistoryRun } from '../schema/history-v1.js';
import type { LoupeReport, TestCase } from '../schema/v2.js';
import {
  analyzeHistory,
  decodeHistory,
  indexHistory,
  type Counters,
  type Exclusion,
  type HistoryAnalysis,
  type HistoryCell,
  type HistoryIndex,
  type HistoryState,
  type NoDeltaReason,
  type NoStatesReason,
  type ResultCode,
  type TestHistory,
} from '../shared/history.js';
import { formatRunStart, type DateFormatOptions } from './datetime.js';
import { plural } from './format.js';
import { isPlainSelection, notComparableLabels } from './selection.js';

/**
 * The run history of the report, from the `loupe-history` block of the page:
 * decoded and analysed once, at load (src/shared/history.ts). Null without
 * history (no block, `null`, a block that does not fit the report): then the
 * report shows no history zone at all.
 */
export interface ReportHistory {
  analysis: HistoryAnalysis;
  /** The history of each test of the report. */
  byTest: ReadonlyMap<TestCase, TestHistory>;
  /** Each test's row in the block (its index in the report), for its strip and other streams. */
  rows: ReadonlyMap<TestCase, number>;
  /** Lookups into the block for the strips, built once. */
  index: HistoryIndex;
}

/** Never throws: anything unreadable is no history. */
export function loadHistory(text: string | null | undefined, report: LoupeReport): ReportHistory | null {
  let value: unknown;
  try {
    value = JSON.parse(text ?? '');
  } catch {
    return null;
  }
  const block = decodeHistory(value, report.tests.length);
  if (block === null) return null;
  const analysis = analyzeHistory(block, report);
  const selection = report.run.selection.id;
  return {
    analysis,
    byTest: new Map(report.tests.map((test, index) => [test, analysis.tests[index] as TestHistory])),
    rows: new Map(report.tests.map((test, index) => [test, index])),
    index: indexHistory(block, selection),
  };
}

export const STATE_LABEL: Record<HistoryState, string> = {
  'new-failure': 'New failure',
  'failed-again': 'Failed again',
  'still-failing': 'Still failing',
  'new-test': 'New test',
  fixed: 'Fixed',
};

/** What each state means, for tooltips: facts the window supports, never a cause. */
export const STATE_HELP: Record<HistoryState, string> = {
  'new-failure': 'Failing now, with no failure in its earlier results in this stream',
  'failed-again': 'Failing now; its last earlier result passed, and an earlier one failed',
  'still-failing': 'Failing now, and in its last earlier result',
  'new-test': 'Failing now, with no earlier result in this stream, which has earlier runs',
  fixed: 'Passing now; its last earlier result failed',
};

/**
 * The id of a state's definition in the view's "What the history states
 * mean" list (HistoryHelp): markers and links point to it with
 * aria-describedby, so the definition is read on focus. One list per view.
 */
export function stateHelpId(state: HistoryState): string {
  return `history-help-${state}`;
}

/**
 * A failing test's state, as the Tests view marks it and the test detail's header shows it: never Fixed, a passing
 * test's; null without history, without states shown, or without a state.
 */
export function failingState(history: ReportHistory | null, test: TestCase): Exclude<HistoryState, 'fixed'> | null {
  if (history === null || test.outcome !== 'failed') return null;
  const state = history.byTest.get(test)?.state ?? null;
  return state === null || state === 'fixed' ? null : state;
}

/** "+3 pts", "−1.5 pts", "no change": the pass rate change, in percentage points. */
export function formatPoints(points: number): string {
  const rounded = Math.round(points * 10) / 10;
  if (rounded === 0) return 'no change';
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded)} ${Math.abs(rounded) === 1 ? 'pt' : 'pts'}`;
}

/** "2 fewer failed tests", "1 more failed test", "as many failed tests". */
export function formatFailedChange(change: number): string {
  if (change === 0) return 'as many failed tests';
  return plural(Math.abs(change), `${change > 0 ? 'more' : 'fewer'} failed test`);
}

/** "3 new failures", "1 new test", "2 still failing", "1 fixed". */
export function stateCount(state: HistoryState, count: number): string {
  return state === 'new-failure' || state === 'new-test' ? plural(count, STATE_LABEL[state].toLowerCase()) : `${count} ${STATE_LABEL[state].toLowerCase()}`;
}

/** An origin in words: "CI", "local", "IDE". */
export const ORIGIN_TEXT: Record<HistoryRun['origin'], string> = { ci: 'CI', local: 'local', ide: 'IDE' };

/** The stream, as its key parts in words: "staging, CI", "default environment, IDE", "staging, CI, branch main". */
export function streamName(stream: HistoryRun['stream']): string {
  return Object.entries(stream)
    .map(([part, value]) => {
      if (part === 'origin') return ORIGIN_TEXT[value as HistoryRun['origin']] ?? value ?? 'no origin';
      if (part === 'branch') return value === null || value === undefined ? 'no branch' : `branch ${value}`;
      return value === 'default' ? 'default environment' : (value ?? 'no environment');
    })
    .join(', ');
}

const STREAM_PART_TEXT: Record<string, string> = { environment: 'an environment', origin: 'an origin (CI, local, IDE)', branch: 'a branch' };

/** What a stream is, from the parts of its key: "A stream is an environment plus an origin (CI, local, IDE); each has its own history." */
export function streamDefinition(stream: HistoryRun['stream']): string {
  const parts = Object.keys(stream).map((part) => STREAM_PART_TEXT[part] ?? part);
  return `A stream is ${parts.join(' plus ')}; each has its own history.`;
}

/**
 * The notes file as the texts name it: the block's `notesPath` (relative to the Playwright config's folder, or a
 * bare name), null with `history.notes: false` or a block that does not say.
 */
export function notesName(block: Pick<EmbeddedHistory, 'notesPath'>): string | null {
  return typeof block.notesPath === 'string' && block.notesPath !== '' ? block.notesPath : null;
}

/** A file reason with no path to name: never reached with a well-formed block, where both go together. */
const SOME_NOTES_FILE = 'the notes file';

/** Where a run's exclusion comes from, for the run that is excluded by the notes file: "from loupe.notes.json". */
export function notesSource(notes: string | null): string {
  return `from ${notes ?? SOME_NOTES_FILE}`;
}

/** What excludes a run, in the texts that explain which runs are used; LOUPE_EXCLUDE alone when no file is read. */
function excludedBy(notes: string | null): string {
  return notes === null ? 'excluded (with LOUPE_EXCLUDE)' : `excluded (with LOUPE_EXCLUDE or in ${notes})`;
}

/**
 * The reasons a run is excluded, with their sources: "staging restored" at launch (the wording from before the
 * notes file), "VPN, from loupe.notes.json" from the file (`notes`, as named), both with their sources when it has both.
 */
export function exclusionReasons(run: Exclusion, notes: string | null): string {
  const file = run.notesExcluded === undefined ? null : `${run.notesExcluded}, ${notesSource(notes)}`;
  if (run.excluded === null) return file ?? '';
  return file === null ? run.excluded : `${run.excluded}, at launch; ${file}`;
}

/** Why no state is shown; `notes` is the notes file as named (notesName). */
export function noStatesText(reason: NoStatesReason, notes: string | null): string {
  switch (reason) {
    case 'first-run':
      return 'First run of this stream: nothing to compare yet.';
    case 'all-skipped':
      return 'The earlier runs of this stream could not be read (a newer history format, or unreadable files): nothing to compare.';
    case 'all-excluded':
      return `Every earlier run of this stream is ${excludedBy(notes)}; history.include: 'all' counts them.`;
  }
}

/** The invalid notes file, as one run-level note of the verdict. */
export function notesInvalidText(notes: string | null): string {
  // A file name starts the sentence as written: "loupe.notes.json could not be read".
  return `${notes ?? 'The notes file'} could not be read: its entries are ignored (see the run output).`;
}

/** The reason of a copied exclusion, for whoever pastes it to replace. */
export const EXCLUDE_PLACEHOLDER = '<reason>';

/**
 * The exclusion of a run (`id`, its history run id), to paste into the notes file, and where it goes; null when it
 * cannot apply: no notes file (`history.notes: false`) or a run that is not recorded (no id). One source for the
 * Run details card's button (the current run, exclusionCopy) and the selected run's (any run of the strip). With a file (read, or invalid and
 * to be fixed), one entry ending with a comma, so it pastes after `"runs": [` in front of other entries, or alone
 * (a trailing comma is accepted); without one, a whole minimal file. The path is the block's: relative to the
 * Playwright config's folder, or a bare name (another drive), then "next to the Playwright config".
 */
export function exclusionCopyFor(id: string | null, block: Pick<EmbeddedHistory, 'notesFile' | 'notesPath'>): { text: string; instruction: string } | null {
  const file = block.notesPath;
  if (block.notesFile === 'off' || typeof id !== 'string' || typeof file !== 'string' || file === '') return null;
  const entry = `{ "run": ${JSON.stringify(id)}, "exclude": ${JSON.stringify(EXCLUDE_PLACEHOLDER)} }`;
  const commit = 'and commit it: it applies from the next run.';
  if (block.notesFile !== 'absent') return { text: `${entry},`, instruction: `Paste it after "runs": [ in ${file} ${commit}` };
  return {
    text: `{\n  "notesVersion": 1,\n  "runs": [\n    ${entry}\n  ]\n}\n`,
    instruction: file.includes('/') ? `Save it as ${file}, relative to the Playwright config's folder, ${commit}` : `Save it as ${file} next to the Playwright config ${commit}`,
  };
}

/** The exclusion of the current run (`current.id`, null when the run is not recorded), for the Run details card. */
export function exclusionCopy(block: Pick<EmbeddedHistory, 'current' | 'notesFile' | 'notesPath'>): { text: string; instruction: string } | null {
  return exclusionCopyFor(block.current.id, block);
}

/** The current run's selection, as the no-delta line names it: plain or not, and its reasons never to compare. */
type CurrentSelection = Parameters<typeof isPlainSelection>[0] & Pick<LoupeReport['run']['selection'], 'notComparable'>;

export function noDeltaText(reason: NoDeltaReason, current: Exclusion, include: 'full' | 'all', notes: string | null, selection: CurrentSelection): string {
  switch (reason) {
    case 'current-excluded':
      return `This run is excluded (${exclusionReasons(current, notes)}): it is not compared with earlier runs.`;
    case 'current-ide':
      return 'This run comes from the IDE (VS Code extension, UI or watch mode): it is not compared with earlier runs.';
    case 'current-not-comparable':
      return `This run is never compared with earlier runs: ${notComparableLabels(selection.notComparable, selection.unknownOptions).join(', ')}.`;
    case 'no-earlier-run':
      return include === 'all'
        ? 'No earlier run in this stream to compare with.'
        : isPlainSelection(selection)
          ? 'No earlier full run in this stream to compare with.'
          : 'No earlier run with this selection in this stream to compare with.';
  }
}

/** A result in a strip or another stream, in words: "passed", "failed", "flaky (passed on retry)", "skipped", "no result". */
export const RESULT_TEXT: Record<ResultCode, string> = {
  P: 'passed',
  F: 'failed',
  K: 'flaky (passed on retry)',
  S: 'skipped',
  '-': 'no result',
};

const ATTEMPT_TEXT: Record<string, string> = { P: 'passed', F: 'failed', T: 'timed out', S: 'skipped', I: 'interrupted' };

/** "2 attempts: failed, passed"; "1 attempt: timed out"; null without attempts. */
export function attemptsText(attempts: string | null): string | null {
  if (!attempts) return null;
  return `${plural(attempts.length, 'attempt')}: ${[...attempts].map((code) => ATTEMPT_TEXT[code] ?? code).join(', ')}`;
}

/** The last status of the first failing attempt, as the cell's name ends with it: "Timeout" for `T`. */
function failureWord(cell: Pick<HistoryCell, 'attempts' | 'failure'>): string | null {
  if (cell.failure?.category) return cell.failure.category;
  return cell.attempts?.includes('T') ? 'timed out' : null;
}

/**
 * How a run drawn apart is used, in one sentence; null for an ordinary run
 * (the current run's selection, not excluded, outside the IDE). Run comparisons
 * (the verdict delta) use only ordinary runs, a test's history every run but
 * excluded ones; `history.include: 'all'` uses every run for both.
 */
export function cellUse(cell: Pick<HistoryCell, 'run' | 'flags'>, include: 'full' | 'all', notes: string | null): string | null {
  const { run, flags } = cell;
  const all = "used, because history.include is 'all'";
  if (flags.includes('excluded')) return `Excluded run (${exclusionReasons(run, notes)}): ${include === 'all' ? all : "not used in this test's history"}`;
  const subject = flags.includes('ide')
    ? 'Run from the IDE'
    : flags.includes('not-comparable')
      ? `Run never compared (${notComparableLabels(run.nc ?? []).join(', ')})`
      : flags.includes('no-selection')
        ? 'Run recorded without its test selection, by an earlier Loupe'
        : flags.includes('other-selection')
          ? "Run with a test selection other than this run's"
          : null;
  if (subject === null) return null;
  return `${subject}: ${include === 'all' ? all : "used in this test's history, not in run comparisons"}`;
}

/**
 * The accessible name of a strip cell, short: "21 Oct 2026, 18:45, CI, failed, Timeout", then one word when the
 * run is drawn apart: "excluded", "other selection" (an IDE run already says "IDE" as its origin). Never a reason or a
 * note: they are in the selected run's details, read as page content. `date` is the run's start as the report
 * formats it.
 */
const APART = [
  ['excluded', 'excluded'],
  ['not-comparable', 'not compared'],
  ['no-selection', 'no selection'],
  ['other-selection', 'other selection'],
] as const;

export function cellName(cell: Pick<HistoryCell, 'run' | 'code' | 'attempts' | 'failure' | 'flags'>, date: string): string {
  const failure = cell.code === 'F' || cell.code === 'K' ? failureWord(cell) : null;
  const apart = APART.filter(([flag]) => cell.flags.includes(flag)).map(([, word]) => word);
  return [date, ORIGIN_TEXT[cell.run.origin], RESULT_TEXT[cell.code], ...(failure ? [failure] : []), ...apart].join(', ');
}

/**
 * Why a failure shows no error text: another signature version, its run's errors left out by the byte budget, or
 * beyond the extracts kept, with the number actually kept (`trimmed.extracts`, else 300). Null when it has one, or
 * no failure.
 */
export function failureGap(cell: Pick<HistoryCell, 'failure'>, trimmed: EmbeddedHistory['trimmed'] = undefined): string | null {
  const { failure } = cell;
  if (failure === null) return null;
  if (!failure.compared) return "Error not compared: this run was recorded with another version of Loupe's error signatures.";
  if (failure.leftOut) return 'Error details of this run were left out to keep the report small.';
  if (failure.extract !== null) return null;
  const kept = trimmed?.extracts;
  if (kept === undefined) return 'Error text not kept: the report keeps the text of the 300 most recently seen errors.';
  if (kept === 0) return 'Error text not kept: to keep the report small, the report keeps no error text.';
  return `Error text not kept: to keep the report small, the report keeps the text of the ${kept === 1 ? 'most recently seen error' : `${kept} most recently seen errors`}.`;
}

/**
 * "a and b", "a, b, and c"; a serial comma too after a date with its time (`dated`, the index of that item), which
 * some locales write with a comma of their own, so the list reads the same in every locale.
 */
function listText(items: readonly string[], dated: number): string {
  if (items.length <= 1) return items[0] ?? '';
  const last = items[items.length - 1] as string;
  const head = items.slice(0, -1);
  return items.length > 2 || (dated >= 0 && dated < head.length) ? `${head.join(', ')}, and ${last}` : `${head[0]} and ${last}`;
}

/**
 * What the byte budget left out, in one sentence for the top of the history, in the order it left them out; null
 * when nothing was. The boundary of the error details is exact: the date with its time, the month written out.
 */
export function trimmedText(block: Pick<EmbeddedHistory, 'trimmed' | 'runs'>, dates: DateFormatOptions = {}): string | null {
  const { trimmed } = block;
  if (trimmed === undefined) return null;
  const items: string[] = [];
  let dated = -1;
  if (trimmed.extracts !== undefined) {
    items.push(trimmed.extracts === 0 ? 'the text of every error' : `the text of all errors but the ${trimmed.extracts === 1 ? 'most recently seen' : `${trimmed.extracts} most recently seen`}`);
  }
  if (trimmed.signaturesBefore !== undefined) {
    const before = Date.parse(trimmed.signaturesBefore);
    const every = block.runs.every((run) => Date.parse(run.startedAt) < before);
    const date = formatRunStart(trimmed.signaturesBefore, dates);
    if (every || date === null) items.push('the error details of every earlier run');
    else dated = items.push(`the error details of runs started before ${date.long}`) - 1;
  }
  if (trimmed.streams !== undefined) items.push(plural(trimmed.streams, 'other stream'));
  if (trimmed.runs !== undefined) items.push(trimmed.runs === 1 ? 'the oldest run' : `the ${trimmed.runs} oldest runs`);
  return items.length === 0 ? null : `To keep the report small, this history leaves out ${listText(items, dated)}.`;
}

/** Under the other streams, when some were left out: the oldest. Null when none was. */
export function streamsLeftOutText(trimmed: EmbeddedHistory['trimmed']): string | null {
  const count = trimmed?.streams;
  if (count === undefined) return null;
  return count === 1
    ? '1 other stream was left out to keep the report small: the one with the oldest latest run.'
    : `${count} other streams were left out to keep the report small: those with the oldest latest runs.`;
}

/** On the Overview, when the oldest runs were left out: states use only the runs kept. Null when none was. */
export function runsLeftOutText(trimmed: EmbeddedHistory['trimmed']): string | null {
  const count = trimmed?.runs;
  if (count === undefined) return null;
  const runs = count === 1 ? 'the oldest run' : `the ${count} oldest runs`;
  return `States use only the runs kept: a test whose earlier failures were all in ${runs} reads as "New failure".`;
}

/**
 * "Failed 5 of the last 20 runs · changed status 9 times · passed on retry 3
 * times". The retry counter only when the stream had retries (`retries`):
 * without them, "passed on retry 0 times" says nothing, and the no-retries
 * line says why.
 */
export function countersText(counters: Counters, retries: boolean): string {
  const times = (count: number) => (count === 1 ? 'once' : `${count} times`);
  const parts = [`Failed ${counters.failures} of the last ${plural(counters.considered, 'run')}`, `changed status ${times(counters.statusChanges)}`];
  if (retries) parts.push(`passed on retry ${times(counters.passedOnRetry)}`);
  return parts.join(' · ');
}

/**
 * What the dot under a run of the strip means, as visible text under the strip when one has it: never the mark
 * alone (an option's name says it with a word, cellName). Runs not compared with this one at run level.
 */
export function stripMarkText(include: 'full' | 'all'): string {
  return `A dot under a run marks a run that run comparisons ${include === 'all' ? "would leave out without history.include 'all'" : 'leave out'}: another test selection (or none recorded), a run never compared, or a run from the IDE.`;
}

/** Which runs each level uses, as `history.include` sets it: the "Which runs are used" paragraph of HistoryHelp. */
export function whichRunsText(include: 'full' | 'all', notes: string | null): string {
  return include === 'full'
    ? `Run comparisons (the change since the previous run) use runs with this run's test selection, outside the IDE, that are not ${excludedBy(notes)}. A test's history (its state, counters and strip) uses every run where it ran, except excluded ones.`
    : `Run comparisons (the change since the previous run) use every run, other selections, ${excludedBy(notes)} and IDE runs included, because history.include is 'all'. A test's history (its state, counters and strip) uses every run where it ran, excluded ones included.`;
}

/** The state of a test in its detail, after its name, with its N for a new failure: "no failure in its last 7 runs in this stream". */
export function stateDetail(state: HistoryState, earlier: number): string {
  switch (state) {
    case 'new-failure':
      return `no failure in its last ${plural(earlier, 'run')} in this stream`;
    case 'failed-again':
      return 'its last earlier result passed, and an earlier one failed';
    case 'still-failing':
      return 'it failed in its last earlier result too';
    case 'new-test':
      return 'no earlier result in this stream, which has earlier runs';
    case 'fixed':
      return 'its last earlier result failed';
  }
}

/** Shown when no run of the window, nor the current run, had retries for the test's project. */
export const NO_RETRIES_TEXT = 'No retries in this stream: only instability across runs can show.';

/** Why another stream may show "no result", reachable as visible text. */
export const NO_RESULT_NOTE =
  "No result: the test is not in that stream's latest run (it was filtered out, or added since). Only the latest run of each other stream is in this report.";
