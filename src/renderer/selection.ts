import type { EmbeddedSelection } from '../schema/history-v1.js';
import type { LoupeReport, Selection, SelectionPattern } from '../schema/v2.js';

/**
 * The test selection of a run in words (`run.selection`, docs/schema/v2.md): the header pill, the verdict, the
 * selected run of a strip and Run details. Every text is already masked by the core. Pure functions, no DOM.
 */

/** Longest part of a short selection (a grep, a file) before it is cut with "…": the whole is in Run details. */
const PART_MAX = 30;

const cut = (text: string, max = PART_MAX): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Reasons a run is partial (docs/schema/v2.md, "Run scope"). Unknown reasons are shown as is. */
const SCOPE_REASON_LABELS: Record<string, string> = {
  env: 'LOUPE_RUN_SCOPE=partial',
  'file-filter': 'file filter',
  grep: 'grep filter',
  'project-filter': 'project filter',
  'last-failed': '--last-failed',
  'only-changed': '--only-changed',
  'test-list': 'test list',
  'unknown-option': 'option unknown to Loupe',
  only: 'test.only',
  shard: 'single shard',
  list: '--list (no test ran)',
};

export function scopeReasonLabel(reason: string): string {
  return SCOPE_REASON_LABELS[reason] ?? reason;
}

/**
 * Why a run is never compared at run level (`Selection.notComparable`), as the scope reasons say them when they
 * share a reason (`--last-failed`, `test.only`). Unknown reasons are shown as is.
 */
const NOT_COMPARABLE_LABELS: Record<string, string> = {
  interrupted: 'interrupted',
  'timed-out': 'global timeout reached',
  'max-failures': 'stopped by --max-failures',
  unknown: 'selection not readable',
};

/** The reasons in words, the unknown options named (masked by the core, never their values). */
export function notComparableLabels(reasons: readonly string[], unknownOptions: readonly string[] = []): string[] {
  return reasons.map((reason) => {
    const label = NOT_COMPARABLE_LABELS[reason] ?? scopeReasonLabel(reason);
    return reason === 'unknown-option' && unknownOptions.length > 0 ? `${label}: ${unknownOptions.join(', ')}` : label;
  });
}

/**
 * Why the current run is never compared, for the verdict: what happened, then why it prevents a comparison, one
 * clause per reason (`Selection.notComparable`). `options` fills the unknown-option clause. Unknown reasons are
 * given as is.
 */
const NOT_COMPARED_WHY: Record<string, (options: string) => string> = {
  env: () => 'LOUPE_RUN_SCOPE=partial was set, which asks never to compare this run',
  'last-failed': () => 'this run reran only the tests that failed before (--last-failed), so its tests depend on the run before',
  'only-changed': () => 'this run ran only the tests of changed files (--only-changed), so its tests depend on the working tree',
  only: () => 'a test.only or describe.only limited this run to the tests it marks, a choice of the moment',
  'unknown-option': (options) => `this run used an option unknown to this Loupe${options}, so what it selected is unknown`,
  interrupted: () => 'this run was interrupted, so its results are incomplete',
  'timed-out': () => 'this run stopped at the global timeout, so its results are incomplete',
  'max-failures': () => 'this run stopped at the maximum number of failures (--max-failures), so its results are incomplete',
  unknown: () => 'Loupe could not read how this run chose its tests, so it cannot tell which runs chose the same ones',
};

/** "Not compared with earlier runs: this run was interrupted, so its results are incomplete." Reasons joined by "; ". */
export function notComparedText(reasons: readonly string[], unknownOptions: readonly string[] = []): string {
  const options = unknownOptions.length > 0 ? ` (${unknownOptions.join(', ')})` : '';
  const why = reasons.map((reason) => NOT_COMPARED_WHY[reason]?.(options) ?? reason);
  return `Not compared with earlier runs: ${why.join('; ')}.`;
}

/** A grep in words: its source, then its flags when they are not Playwright's for `--grep` (`gi`). */
const pattern = (item: SelectionPattern, short: boolean): string => (short ? cut(item.source) : item.flags === 'gi' ? item.source : `/${item.source}/${item.flags}`);

/**
 * What chose the tests, as parts in the order of the pill: projects, greps, files, test lists, then the options.
 * `short` cuts each part for the header: two projects then `+N`, a long grep or file cut, several files counted.
 * Empty for a plain `playwright test`. A merged run's projects are those the blobs had, not a choice: left out.
 */
export function selectionParts(selection: EmbeddedSelection, short: boolean): string[] {
  const { projects, files } = selection;
  const parts: string[] = [];
  if (projects !== null && selection.source !== 'merge') {
    parts.push(short && projects.length > 3 ? `${projects.slice(0, 2).join(', ')} +${projects.length - 2}` : projects.join(', '));
  }
  for (const item of selection.grep) parts.push(`grep ${pattern(item, short)}`);
  for (const item of selection.grepInvert) parts.push(`grep-invert ${pattern(item, short)}`);
  if (files.length > 0) parts.push(short && files.length > 1 ? `${files.length} files` : files.map((file) => (short ? cut(file) : file)).join(', '));
  if (selection.testList !== null) parts.push(`test list ${short ? cut(selection.testList) : selection.testList}`);
  if (selection.testListInvert !== null) parts.push(`test list invert ${short ? cut(selection.testListInvert) : selection.testListInvert}`);
  if (selection.browser !== null) parts.push(`browser ${selection.browser}`);
  if (selection.noDeps) parts.push('no dependencies');
  if (selection.repeatEach !== null) parts.push(`repeat each ${selection.repeatEach}`);
  if (selection.shard !== null) parts.push(`shard ${selection.shard.current} of ${selection.shard.total}`);
  return parts;
}

/** A plain `playwright test`: nothing chose its tests. Its comparisons say "full run", as before selections. */
export function isPlainSelection(selection: EmbeddedSelection): boolean {
  return selection.source === 'command' && selectionParts(selection, true).length === 0;
}

/** Scope reasons the selection's parts already say: the rest (`--last-failed`, `test.only`, …) follows them in the pill. */
const SAID_BY_PARTS = new Set(['file-filter', 'grep', 'project-filter', 'test-list', 'shard']);

/**
 * The header pill: `Selection: regression · app, webhooks · grep @regression`, the npm script first (the name people
 * know), then the selection's short parts, then the scope reasons they do not say. Null for a run nothing selected.
 * `short` is what narrow headers show. The whole selection is in Run details, which the pill links to.
 */
export function selectionPillText(run: Pick<LoupeReport['run'], 'scope' | 'scopeReasons' | 'selection'>): { full: string; short: string } | null {
  const { selection } = run;
  const reasons = run.scopeReasons.filter((reason) => !SAID_BY_PARTS.has(reason));
  let parts = [...selectionParts(selection, true), ...reasons.map(scopeReasonLabel)];
  // A partial run whose reasons the parts did not show (a selection that could not be read): its reasons.
  if (parts.length === 0 && run.scope === 'partial') parts = run.scopeReasons.map(scopeReasonLabel);
  if (parts.length === 0 && run.scope !== 'partial') return null;
  if (selection.script !== null) parts.unshift(cut(selection.script));
  return { full: parts.length > 0 ? `Selection: ${parts.join(' · ')}` : 'Selection', short: 'Selection' };
}

/**
 * The selection of a run of the strip, whole, for its "Test selection" fact: "full run" for a plain one, "merged
 * reports: a, b" for a merge, the npm script first. Null when its run file has none (an earlier Loupe).
 */
export function selectionText(selection: EmbeddedSelection | null, script: string | null | undefined): string | null {
  if (selection === null) return null;
  const parts = selectionParts(selection, false);
  if (selection.source === 'merge') parts.unshift(`merged reports${selection.projects ? `: ${selection.projects.join(', ')}` : ''}`);
  if (selection.source === 'unknown') parts.unshift('not readable');
  if (parts.length === 0) parts.push('full run');
  if (script) parts.unshift(`npm script ${script}`);
  return parts.join(' · ');
}

/** "previous run", "previous full run", "previous run with the same selection": the run the verdict compares with. */
export function previousRunText(include: 'full' | 'all', selection: EmbeddedSelection): string {
  return include === 'all' ? 'previous run' : isPlainSelection(selection) ? 'previous full run' : 'previous run with the same selection';
}

/** Where a grep comes from, after it in Run details. */
const FROM: Record<SelectionPattern['from'], string> = { cli: 'command line', config: 'config' };

export interface SelectionRow {
  label: string;
  value: string;
  /** Shown in monospace: the selection id. */
  code?: boolean;
}

/**
 * The selection in full, as the rows of Run details' "Test selection" group: every part that is set, where each
 * grep comes from, the reasons never to compare, and the id. Empty values are left out.
 */
export function selectionRows(selection: Selection): SelectionRow[] {
  const rows: SelectionRow[] = [];
  const add = (label: string, value: string | null | false, code = false): void => {
    if (value) rows.push(code ? { label, value, code } : { label, value });
  };
  const greps = (list: readonly SelectionPattern[]): string => list.map((item) => `${pattern(item, false)} (${FROM[item.from]})`).join('; ');
  add('npm script', selection.script);
  add('Read from', selection.source === 'merge' && 'merged reports');
  add('Projects', selection.projects === null ? selection.source === 'command' && 'every default project' : selection.projects.join(', '));
  add('Dependencies', selection.noDeps && 'not run (--no-deps)');
  add('Grep', greps(selection.grep));
  add('Grep invert', greps(selection.grepInvert));
  add('Files', selection.files.join(', '));
  add('Test list', selection.testList);
  add('Test list invert', selection.testListInvert);
  add('Browser', selection.browser);
  add('Repeat each', selection.repeatEach !== null && String(selection.repeatEach));
  add('Shard', selection.shard && `${selection.shard.current} of ${selection.shard.total}`);
  add('Config', selection.config);
  add('Unknown options', selection.unknownOptions.join(', '));
  add('Compared', selection.notComparable.length > 0 ? `never: ${notComparableLabels(selection.notComparable).join(', ')}` : 'with earlier runs of the same selection');
  add('Id', selection.id, true);
  return rows;
}
