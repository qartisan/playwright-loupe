import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { facetCounts, filterContext, filterDomain, filterTests } from '../src/renderer/filters/match.js';
import { EMPTY_FILTERS, parseFilters, serializeFilters } from '../src/renderer/filters/url.js';
import {
  EXCLUDE_PLACEHOLDER,
  attemptsText,
  cellName,
  cellUse,
  countersText,
  exclusionCopy,
  exclusionCopyFor,
  exclusionReasons,
  failureGap,
  formatFailedChange,
  formatPoints,
  loadHistory,
  noDeltaText,
  noStatesText,
  notesInvalidText,
  notesName,
  runsLeftOutText,
  stateCount,
  stateDetail,
  streamDefinition,
  streamName,
  streamsLeftOutText,
  stripMarkText,
  trimmedText,
  whichRunsText,
  type ReportHistory,
} from '../src/renderer/history.js';
import { notComparableLabels, notComparedText, previousRunText, selectionText } from '../src/renderer/selection.js';
import { NOT_COMPARABLE_REASONS } from '../src/core/selection.js';
import { PLAIN_SELECTION, makeSelection } from './helpers/history.js';
import type { EmbeddedRun, Trimmed } from '../src/schema/history-v1.js';
import type { LoupeReport } from '../src/schema/v2.js';

/** The default notes file, as the block names it. */
const N = 'loupe.notes.json';
import { HISTORY_STATES, testCells, type HistoryCell, type HistoryState } from '../src/shared/history.js';
import { historyScenario, type HistoryScenario } from './helpers/history-scenarios.js';

const sample = JSON.parse(readFileSync(new URL('../src/renderer/dev/sample.json', import.meta.url), 'utf8')) as LoupeReport;

/** The report and its history as the page would load them, for a dev scenario. */
function loaded(name: HistoryScenario): { report: LoupeReport; history: ReportHistory | null } {
  const { report, history } = historyScenario(name, sample);
  return { report, history: loadHistory(JSON.stringify(history), report) };
}

describe('loadHistory', () => {
  it('no history: null, an untouched placeholder, invalid JSON, nothing', () => {
    for (const text of ['null', '__LOUPE_HISTORY__', '{', '', undefined, null]) expect(loadHistory(text, sample), String(text)).toBeNull();
  });

  it('a block that does not fit the report: no history', () => {
    const { history } = historyScenario('normal', sample);
    expect(loadHistory(JSON.stringify(history), { ...sample, tests: sample.tests.slice(1) })).toBeNull();
  });

  it('the history of each test, by test', () => {
    const { report, history } = loaded('normal');
    expect(history?.byTest.size).toBe(report.tests.length);
    expect(history?.byTest.get(report.tests[0] as never)).toBe(history?.analysis.tests[0]);
  });
});

describe('the history facet in the URL', () => {
  it('is written after the failure point, its values sorted', () => {
    expect(serializeFilters({ ...EMPTY_FILTERS, facets: { history: ['still-failing', 'fixed'], point: ['a.ts#f'], status: ['failed'] } })).toBe(
      'status=failed&point=a.ts%23f&history=fixed,still-failing',
    );
  });

  it('is read back; without a domain every value is kept', () => {
    expect(parseFilters('history=new-test,fixed').facets).toEqual({ history: ['fixed', 'new-test'] });
  });
});

describe('the history facet in the filter domain', () => {
  it('without history: absent, and a history= parameter is dropped', () => {
    const domain = filterDomain(sample);
    expect(domain.has('history')).toBe(false);
    expect(parseFilters('history=fixed&status=failed', domain).facets).toEqual({ status: ['failed'] });
  });

  it.each(['first-run', 'skipped', 'all-excluded'] as const)('%s: no state shown, so the facet is absent too', (name) => {
    const { report, history } = loaded(name);
    expect(history).not.toBeNull();
    expect(filterDomain(report, history).has('history')).toBe(false);
  });

  it('with states: right after the status, the states present in their fixed order', () => {
    const { report, history } = loaded('normal');
    const domain = filterDomain(report, history);
    expect([...domain.keys()].slice(0, 2)).toEqual(['status', 'history']);
    expect([...(domain.get('history') ?? [])]).toEqual(HISTORY_STATES.filter((state) => (history?.analysis.counts[state] ?? 0) > 0));
  });

  it('leaves out a state no test has', () => {
    const { report, history } = loaded('second-run');
    expect(history?.analysis.counts['still-failing']).toBe(0);
    expect(filterDomain(report, history).get('history')?.has('still-failing')).toBe(false);
  });
});

describe('filtering on history states', () => {
  const { report, history } = loaded('normal');
  const context = filterContext(report, history);
  const domain = filterDomain(report, history);
  const tests = (states: HistoryState[]) => filterTests(report.tests, { ...EMPTY_FILTERS, facets: { history: states } }, context);

  it('OR within the facet: the tests in either state, as many as the dashboard counts', () => {
    const counts = history?.analysis.counts as Record<HistoryState, number>;
    expect(tests(['fixed'])).toHaveLength(counts.fixed);
    expect(tests(['fixed', 'new-failure'])).toHaveLength(counts.fixed + counts['new-failure']);
    expect(tests(['still-failing']).every((test) => history?.byTest.get(test)?.state === 'still-failing')).toBe(true);
  });

  it('AND across facets: fixed tests are not failing', () => {
    expect(filterTests(report.tests, { ...EMPTY_FILTERS, facets: { history: ['fixed'], status: ['failed'] } }, context)).toEqual([]);
  });

  it('counts per state, as the facet menu shows them', () => {
    expect(Object.fromEntries(facetCounts(report.tests, EMPTY_FILTERS, domain, context).get('history') ?? [])).toEqual(
      Object.fromEntries(HISTORY_STATES.map((state) => [state, history?.analysis.counts[state]]).filter(([, count]) => (count as number) > 0)),
    );
  });

  it('a test without a state has no value', () => {
    const passing = report.tests.find((test) => history?.byTest.get(test)?.state === null);
    expect(passing && filterContext(report, history).historyStates.has(passing)).toBe(false);
  });
});

describe('verdict history texts', () => {
  it('state counts', () => {
    expect(['new-failure', 'new-test', 'failed-again', 'still-failing', 'fixed'].map((state) => stateCount(state as HistoryState, 1))).toEqual([
      '1 new failure',
      '1 new test',
      '1 failed again',
      '1 still failing',
      '1 fixed',
    ]);
    expect(stateCount('new-failure', 3)).toBe('3 new failures');
    expect(stateCount('still-failing', 0)).toBe('0 still failing');
  });

  it('the pass rate change in points, the failed tests change', () => {
    expect([formatPoints(3), formatPoints(-1.54), formatPoints(1), formatPoints(0.04), formatPoints(-0.04)]).toEqual(['+3 pts', '−1.5 pts', '+1 pt', 'no change', 'no change']);
    expect([formatFailedChange(-2), formatFailedChange(1), formatFailedChange(0)]).toEqual(['2 fewer failed tests', '1 more failed test', 'as many failed tests']);
  });

  it('why there is no delta, why no state is shown; never a cause', () => {
    const none = { excluded: null };
    const P = PLAIN_SELECTION;
    const selected = makeSelection({ projects: ['app'] });
    expect(noDeltaText('current-excluded', { excluded: 'staging restored' }, 'full', N, P)).toBe('This run is excluded (staging restored): it is not compared with earlier runs.');
    expect(noDeltaText('current-excluded', { excluded: null, notesExcluded: 'bad merge' }, 'full', N, P)).toBe('This run is excluded (bad merge, from loupe.notes.json): it is not compared with earlier runs.');
    expect(noDeltaText('current-excluded', { excluded: 'restore', notesExcluded: 'bad merge' }, 'full', N, P)).toBe(
      'This run is excluded (restore, at launch; bad merge, from loupe.notes.json): it is not compared with earlier runs.',
    );
    expect(noDeltaText('no-earlier-run', none, 'full', N, selected)).toBe('No earlier run with this selection in this stream to compare with.');
    expect(noDeltaText('no-earlier-run', none, 'full', N, P)).toBe('No earlier full run in this stream to compare with.');
    expect(noDeltaText('no-earlier-run', none, 'all', N, selected)).toBe('No earlier run in this stream to compare with.');
    // Every reason named, the unknown options by name.
    const never = makeSelection({ unknownOptions: ['--new-option'], notComparable: ['last-failed', 'unknown-option', 'timed-out'] });
    expect(noDeltaText('current-not-comparable', none, 'full', N, never)).toBe(
      'Not compared with earlier runs: this run reran only the tests that failed before (--last-failed), so its tests depend on the run before; this run used an option unknown to this Loupe (--new-option), so what it selected is unknown; this run stopped at the global timeout, so its results are incomplete.',
    );
    expect(noStatesText('first-run', N)).toBe('First run of this stream: nothing to compare yet.');
    expect(noStatesText('all-excluded', N)).toBe("Every earlier run of this stream is excluded (with LOUPE_EXCLUDE or in loupe.notes.json); history.include: 'all' counts them.");
    expect(notesInvalidText(N)).toBe('loupe.notes.json could not be read: its entries are ignored (see the run output).');
    for (const text of [...(['first-run', 'all-skipped', 'all-excluded'] as const).map((reason) => noStatesText(reason, N)), noDeltaText('current-ide', none, 'full', N, P), noDeltaText('current-not-comparable', none, 'full', N, never)]) {
      expect(text).not.toMatch(/root cause|because of/i);
    }
  });

  it('the stream by its key parts in words, an unknown branch named', () => {
    expect(streamName({ environment: 'staging', origin: 'ci' })).toBe('staging, CI');
    expect(streamName({ environment: 'default', origin: 'ide' })).toBe('default environment, IDE');
    expect(streamName({ environment: 'staging', origin: 'local', branch: null })).toBe('staging, local, no branch');
    expect(streamName({ origin: 'ci', branch: 'main' })).toBe('CI, branch main');
  });

  it('which runs are used, as history.include sets it', () => {
    expect(whichRunsText('full', N)).toMatch(/^Run comparisons .* use runs with this run's test selection, outside the IDE, that are not excluded \(with LOUPE_EXCLUDE or in loupe\.notes\.json\)\. A test's history .* except excluded ones\.$/);
    expect(whichRunsText('all', N)).toMatch(
      /^Run comparisons .* use every run, other selections, excluded \(with LOUPE_EXCLUDE or in loupe\.notes\.json\) and IDE runs included, because history\.include is 'all'\. A test's history .* excluded ones included\.$/,
    );
  });

  it('what a stream is, from the parts of its key', () => {
    expect(streamDefinition({ environment: 'default', origin: 'local' })).toBe('A stream is an environment plus an origin (CI, local, IDE); each has its own history.');
    expect(streamDefinition({ environment: 'x', origin: 'ci', branch: 'main' })).toMatch(/^A stream is an environment plus an origin \(CI, local, IDE\) plus a branch;/);
  });
});

describe('the notes file named as configured', () => {
  const CUSTOM = 'e2e/team-notes.json';
  const ABOVE = '../shared/loupe.notes.json';

  it.each([CUSTOM, ABOVE])('every text that names the file names %s, never loupe.notes.json', (notes) => {
    const texts = [
      notesInvalidText(notes),
      noStatesText('all-excluded', notes),
      whichRunsText('full', notes),
      whichRunsText('all', notes),
      exclusionReasons({ excluded: null, notesExcluded: 'VPN' }, notes),
      exclusionReasons({ excluded: 'restore', notesExcluded: 'VPN' }, notes),
      noDeltaText('current-excluded', { excluded: null, notesExcluded: 'bad merge' }, 'full', notes, PLAIN_SELECTION),
    ];
    for (const text of texts) {
      expect(text).toContain(notes);
      // The configured path removed, the default name is nowhere left.
      expect(text.replaceAll(notes, '')).not.toContain('loupe.notes.json');
    }
    expect(notesInvalidText(notes)).toBe(`${notes} could not be read: its entries are ignored (see the run output).`);
    expect(noStatesText('all-excluded', notes)).toBe(`Every earlier run of this stream is excluded (with LOUPE_EXCLUDE or in ${notes}); history.include: 'all' counts them.`);
    expect(whichRunsText('full', notes)).toContain(`that are not excluded (with LOUPE_EXCLUDE or in ${notes}).`);
    expect(whichRunsText('all', notes)).toContain(`other selections, excluded (with LOUPE_EXCLUDE or in ${notes}) and IDE runs included`);
    expect(exclusionReasons({ excluded: 'restore', notesExcluded: 'VPN' }, notes)).toBe(`restore, at launch; VPN, from ${notes}`);
  });

  it('history.notes: false names no file: LOUPE_EXCLUDE alone; a block that does not say gives the notes file', () => {
    expect(noStatesText('all-excluded', null)).toBe("Every earlier run of this stream is excluded (with LOUPE_EXCLUDE); history.include: 'all' counts them.");
    expect(whichRunsText('full', null)).toContain('that are not excluded (with LOUPE_EXCLUDE).');
    expect(exclusionReasons({ excluded: null, notesExcluded: 'VPN' }, null)).toBe('VPN, from the notes file');
    expect(notesInvalidText(null)).toBe('The notes file could not be read: its entries are ignored (see the run output).');
    expect([notesName({ notesPath: 'e2e/x.json' }), notesName({ notesPath: null }), notesName({ notesPath: '' }), notesName({} as never)]).toEqual(['e2e/x.json', null, null, null]);
  });
});

describe('test detail texts', () => {
  const run = { origin: 'ci', excluded: null, scopeReasons: [] } as unknown as HistoryCell['run'];
  const cell = (fields: Partial<HistoryCell> = {}): HistoryCell =>
    ({ index: 0, run, code: 'F', attempts: 'FT', flags: [], runCounts: true, counts: true, failure: { category: 'Timeout', extract: 'x', cut: false, compared: true, leftOut: false }, ...fields }) as HistoryCell;

  it('the name of a cell, short: date, origin, result, category, then one word for a run drawn apart; never a reason or a note', () => {
    expect(cellName(cell(), '12 Nov 14:03')).toBe('12 Nov 14:03, CI, failed, Timeout');
    expect(cellName(cell({ code: 'P', failure: null, attempts: 'P' }), 'd')).toBe('d, CI, passed');
    expect(cellName(cell({ code: '-', failure: null, attempts: null }), 'd')).toBe('d, CI, no result');
    const excluded = { ...run, excluded: 'restore', notesExcluded: 'staging down', note: 'after the refactor' };
    expect(cellName(cell({ run: excluded, flags: ['excluded'], runCounts: false, counts: false }), 'd')).toBe('d, CI, failed, Timeout, excluded');
    // Excluded, at any include: the word is a fact of the run, how it is used is in its details.
    expect(cellName(cell({ run: excluded, flags: ['excluded'], runCounts: true }), 'd')).toBe('d, CI, failed, Timeout, excluded');
    expect(cellName(cell({ flags: ['other-selection'] }), 'd')).toBe('d, CI, failed, Timeout, other selection');
    expect(cellName(cell({ flags: ['no-selection'] }), 'd')).toBe('d, CI, failed, Timeout, no selection');
    expect(cellName(cell({ flags: ['not-comparable', 'other-selection'] }), 'd')).toBe('d, CI, failed, Timeout, not compared, other selection');
    // An IDE run says so by its origin, with no more word.
    expect(cellName(cell({ run: { ...run, origin: 'ide' }, flags: ['ide', 'other-selection'] }), 'd')).toBe('d, IDE, failed, Timeout, other selection');
    expect(cellName(cell({ run: { ...run, origin: 'ide' }, flags: ['ide'] }), 'd')).toBe('d, IDE, failed, Timeout');
    expect(cellName(cell({ run: { ...run, note: 'after the refactor' } }), 'd')).toBe('d, CI, failed, Timeout');
  });

  it('how a run is used: nothing for an ordinary run, one sentence otherwise', () => {
    expect(cellUse(cell(), 'full', N)).toBeNull();
    expect(cellUse(cell(), 'all', N)).toBeNull();
    const partial = { ...run, scopeReasons: ['grep', 'project'] };
    expect(cellUse(cell({ run: partial, flags: ['other-selection'] }), 'full', N)).toBe("Run with a test selection other than this run's: used in this test's history, not in run comparisons");
    expect(cellUse(cell({ flags: ['no-selection'] }), 'full', N)).toBe("Run recorded without its test selection, by an earlier Loupe: used in this test's history, not in run comparisons");
    const lastFailed = { ...run, nc: ['last-failed'] };
    expect(cellUse(cell({ run: lastFailed, flags: ['not-comparable'] }), 'full', N)).toBe("Run never compared (--last-failed): used in this test's history, not in run comparisons");
    expect(cellUse(cell({ flags: ['ide'] }), 'full', N)).toBe("Run from the IDE: used in this test's history, not in run comparisons");
    expect(cellUse(cell({ run: partial, flags: ['ide', 'other-selection'] }), 'full', N)).toBe("Run from the IDE: used in this test's history, not in run comparisons");
    expect(cellUse(cell({ run: { ...run, excluded: 'x' }, flags: ['excluded'], runCounts: false }), 'full', N)).toBe("Excluded run (x): not used in this test's history");
    expect(cellUse(cell({ run: { ...run, excluded: 'x' }, flags: ['excluded'], runCounts: true }), 'all', N)).toBe("Excluded run (x): used, because history.include is 'all'");
    // With include: 'all', run comparisons use partial and IDE runs too.
    expect(cellUse(cell({ flags: ['ide'] }), 'all', N)).toBe("Run from the IDE: used, because history.include is 'all'");
    for (const flags of [['ide'], ['other-selection'], ['no-selection'], ['not-comparable']] as const) expect(cellUse(cell({ run: partial, flags: [...flags] }), 'full', N)).not.toMatch(/not used/);
  });

  it('an exclusion says where it comes from: the launch wording unchanged, the file named, both with their sources', () => {
    expect(exclusionReasons({ excluded: 'restore' }, N)).toBe('restore');
    expect(exclusionReasons({ excluded: null, notesExcluded: 'VPN' }, N)).toBe('VPN, from loupe.notes.json');
    expect(exclusionReasons({ excluded: 'restore', notesExcluded: 'VPN' }, N)).toBe('restore, at launch; VPN, from loupe.notes.json');
    const fromFile = { ...run, notesExcluded: 'staging down' };
    expect(cellUse(cell({ run: fromFile, flags: ['excluded'], runCounts: false }), 'full', N)).toBe("Excluded run (staging down, from loupe.notes.json): not used in this test's history");
    expect(cellUse(cell({ run: fromFile, flags: ['excluded'], runCounts: true }), 'all', N)).toBe("Excluded run (staging down, from loupe.notes.json): used, because history.include is 'all'");
    const both = { ...run, excluded: 'restore', notesExcluded: 'staging down' };
    expect(cellUse(cell({ run: both, flags: ['excluded'], runCounts: false, counts: false }), 'full', N)).toBe(
      "Excluded run (restore, at launch; staging down, from loupe.notes.json): not used in this test's history",
    );
    // A note alone: an ordinary run, whose name says nothing more.
    expect(cellUse(cell({ run: { ...run, note: 'after the refactor' } }), 'full', N)).toBeNull();
  });

  it('why a failure shows no error text', () => {
    expect(failureGap(cell({ failure: { category: null, extract: null, cut: false, compared: false, leftOut: false } }))).toMatch(/^Error not compared: /);
    expect(failureGap(cell({ failure: { category: 'Timeout', extract: null, cut: false, compared: true, leftOut: false } }))).toMatch(/^Error text not kept: .*300/);
    expect(failureGap(cell())).toBeNull();
    expect(failureGap(cell({ failure: null }))).toBeNull();
  });

  it("a failure whose run's errors were left out: its own line, never read as no error; the extracts kept, counted", () => {
    const leftOut = cell({ failure: { category: null, extract: null, cut: false, compared: true, leftOut: true } });
    expect(failureGap(leftOut)).toBe('Error details of this run were left out to keep the report small.');
    // Its name is a failed run's, as before: nothing is added to it.
    expect(cellName(leftOut, '12 Nov 14:03')).toBe('12 Nov 14:03, CI, failed, timed out');
    const textless = cell({ failure: { category: 'Timeout', extract: null, cut: false, compared: true, leftOut: false } });
    expect([0, 1, 120].map((extracts) => failureGap(textless, { extracts }))).toEqual([
      'Error text not kept: to keep the report small, the report keeps no error text.',
      'Error text not kept: to keep the report small, the report keeps the text of the most recently seen error.',
      'Error text not kept: to keep the report small, the report keeps the text of the 120 most recently seen errors.',
    ]);
    // Without the extracts cut (no trimmed record, or another part only): the 300 of every report.
    for (const trimmed of [undefined, { streams: 2 }]) expect(failureGap(textless, trimmed)).toBe('Error text not kept: the report keeps the text of the 300 most recently seen errors.');
  });

  it('attempts, counters, the state with its N', () => {
    expect([attemptsText('FTP'), attemptsText('P'), attemptsText(null)]).toEqual(['3 attempts: failed, timed out, passed', '1 attempt: passed', null]);
    expect(countersText({ failures: 5, statusChanges: 9, passedOnRetry: 3, considered: 20 }, true)).toBe('Failed 5 of the last 20 runs · changed status 9 times · passed on retry 3 times');
    expect(countersText({ failures: 1, statusChanges: 1, passedOnRetry: 0, considered: 1 }, true)).toBe('Failed 1 of the last 1 run · changed status once · passed on retry 0 times');
    // Without retries in the stream, no retry counter: "passed on retry 0 times" would say nothing.
    expect(countersText({ failures: 5, statusChanges: 9, passedOnRetry: 0, considered: 20 }, false)).toBe('Failed 5 of the last 20 runs · changed status 9 times');
    expect(stateDetail('new-failure', 7)).toBe('no failure in its last 7 runs in this stream');
    for (const state of HISTORY_STATES) expect(stateDetail(state, 3)).not.toMatch(/root cause|because/i);
  });
});

describe('the exclusion copied for the current run', () => {
  const current = { origin: 'local' as const, excluded: null, id: 'github-actions-1234567890-3f9a2c1d' };
  const copy = (notesFile: 'absent' | 'read' | 'invalid' | 'off', notesPath: string | null = 'loupe.notes.json', id: string | null = current.id) =>
    exclusionCopy({ current: { ...current, id }, notesFile, notesPath });

  it("the current run's id, escaped as JSON, and a reason to replace", () => {
    const entry = `{ "run": "${current.id}", "exclude": "${EXCLUDE_PLACEHOLDER}" }`;
    expect(copy('read')?.text).toBe(`${entry},`);
    expect(copy('invalid')?.text).toBe(`${entry},`);
    expect(JSON.parse(copy('absent')?.text ?? '')).toEqual({ notesVersion: 1, runs: [{ run: current.id, exclude: EXCLUDE_PLACEHOLDER }] });
    expect(exclusionCopy({ current: { ...current, id: 'a"b\\c' }, notesFile: 'read', notesPath: 'loupe.notes.json' })?.text).toContain('"run": "a\\"b\\\\c"');
  });

  it('where it goes: pasted into the file, or saved next to the config or at a path relative to its folder', () => {
    expect(copy('read', 'e2e/notes.json')?.instruction).toBe('Paste it after "runs": [ in e2e/notes.json and commit it: it applies from the next run.');
    expect(copy('absent')?.instruction).toBe('Save it as loupe.notes.json next to the Playwright config and commit it: it applies from the next run.');
    expect(copy('absent', '../shared/loupe.notes.json')?.instruction).toBe(
      "Save it as ../shared/loupe.notes.json, relative to the Playwright config's folder, and commit it: it applies from the next run.",
    );
  });

  it("any run's id, from one source: the current run's is exclusionCopy's", () => {
    const block = { notesFile: 'read' as const, notesPath: 'e2e/notes.json' };
    expect(exclusionCopyFor('dev-local-3', block)).toEqual({
      text: `{ "run": "dev-local-3", "exclude": "${EXCLUDE_PLACEHOLDER}" },`,
      instruction: 'Paste it after "runs": [ in e2e/notes.json and commit it: it applies from the next run.',
    });
    expect(exclusionCopy({ ...block, current })).toEqual(exclusionCopyFor(current.id, block));
    expect(exclusionCopyFor(null, block)).toBeNull();
    expect(exclusionCopyFor('dev-local-3', { notesFile: 'off', notesPath: null })).toBeNull();
  });

  it('nothing to copy: history.notes: false, a run not recorded, no path', () => {
    expect(copy('off', null)).toBeNull();
    expect(copy('off')).toBeNull();
    expect(copy('read', 'loupe.notes.json', null)).toBeNull();
    expect(copy('read', null)).toBeNull();
    expect(copy('absent', '')).toBeNull();
  });
});

describe('what the report left out to stay small', () => {
  const dates = { locale: 'en-GB', timeZone: 'Europe/Paris' };
  const runs = [{ startedAt: '2026-11-01T09:00:00.000Z' }, { startedAt: '2026-11-03T13:03:00.000Z' }, { startedAt: '2026-11-04T08:00:00.000Z' }] as EmbeddedRun[];
  const text = (trimmed: Trimmed | undefined) => trimmedText(trimmed === undefined ? { runs } : { trimmed, runs }, dates);

  it('nothing without a trimmed record', () => {
    expect([text(undefined), streamsLeftOutText(undefined), runsLeftOutText(undefined)]).toEqual([null, null, null]);
    expect([streamsLeftOutText({ extracts: 3 }), runsLeftOutText({ streams: 1 })]).toEqual([null, null]);
  });

  it('the boundary of the error details, exact: the date with its time, the month written out', () => {
    const sentence = text({ signaturesBefore: '2026-11-03T13:03:00.000Z' });
    expect(sentence).toBe('To keep the report small, this history leaves out the error details of runs started before 3 November 2026 at 14:03 CET.');
    // Every run of the window before it (the date is then the current run's): no date to give.
    expect(text({ signaturesBefore: '2026-11-05T00:00:00.000Z' })).toBe('To keep the report small, this history leaves out the error details of every earlier run.');
  });

  it('each part, in the order the budget leaves them out, joined in plain words', () => {
    expect(text({ extracts: 0 })).toBe('To keep the report small, this history leaves out the text of every error.');
    expect(text({ extracts: 1 })).toBe('To keep the report small, this history leaves out the text of all errors but the most recently seen.');
    expect(text({ extracts: 40, streams: 1 })).toBe('To keep the report small, this history leaves out the text of all errors but the 40 most recently seen and 1 other stream.');
    expect(text({ signaturesBefore: '2026-11-03T13:03:00.000Z', streams: 2 })).toBe(
      'To keep the report small, this history leaves out the error details of runs started before 3 November 2026 at 14:03 CET, and 2 other streams.',
    );
    expect(text({ extracts: 0, signaturesBefore: '2026-11-03T13:03:00.000Z', streams: 2, runs: 1 })).toBe(
      'To keep the report small, this history leaves out the text of every error, the error details of runs started before 3 November 2026 at 14:03 CET, 2 other streams, and the oldest run.',
    );
    expect(text({ runs: 3 })).toBe('To keep the report small, this history leaves out the 3 oldest runs.');
  });

  it('under the other streams, and on the Overview for the oldest runs', () => {
    expect(streamsLeftOutText({ streams: 1 })).toBe('1 other stream was left out to keep the report small: the one with the oldest latest run.');
    expect(streamsLeftOutText({ streams: 2 })).toBe('2 other streams were left out to keep the report small: those with the oldest latest runs.');
    expect(runsLeftOutText({ runs: 1 })).toBe('States use only the runs kept: a test whose earlier failures were all in the oldest run reads as "New failure".');
    expect(runsLeftOutText({ runs: 4 })).toBe('States use only the runs kept: a test whose earlier failures were all in the 4 oldest runs reads as "New failure".');
  });

  it("a past cell whose run's errors were left out is a failure the report does not keep, never no error", () => {
    const { history } = loaded('trimmed');
    if (!history) throw new Error('no history');
    const block = history.analysis.history;
    const before = block.trimmed?.signaturesBefore;
    // The extracts, then the errors of every run but the newest few: the boundary is the start of a run of the window.
    expect(block.trimmed).toEqual({ extracts: 0, signaturesBefore: expect.any(String) });
    expect(block.runs.slice(1).map((run) => run.startedAt)).toContain(before);
    const { index } = history;
    let leftOut = 0;
    for (let test = 0; test < 200; test++) {
      for (const cell of testCells(block, index, test)) {
        if (cell.code !== 'F' && cell.code !== 'K') continue;
        const cut = Date.parse(cell.run.startedAt) < Date.parse(before ?? '');
        expect(cell.failure, `test ${test}, run ${cell.index}`).not.toBeNull();
        expect(cell.failure?.leftOut).toBe(cut);
        if (cut) leftOut++;
      }
    }
    expect(leftOut).toBeGreaterThan(100);
  });
});

describe('selection texts of the history', () => {
  it('the run the verdict compares with: the previous full run for a plain one, with the same selection otherwise', () => {
    expect(previousRunText('full', PLAIN_SELECTION)).toBe('previous full run');
    expect(previousRunText('full', makeSelection({ grep: [{ source: '@smoke', flags: 'gi', from: 'cli' }] }))).toBe('previous run with the same selection');
    expect(previousRunText('full', makeSelection({ source: 'merge', projects: ['a'], config: null }))).toBe('previous run with the same selection');
    expect(previousRunText('all', makeSelection({ projects: ['a'] }))).toBe('previous run');
  });

  it('a run\'s test selection, whole: full run, the npm script first, a merge, an unreadable one, none recorded', () => {
    expect(selectionText(PLAIN_SELECTION, undefined)).toBe('full run');
    const long = makeSelection({ projects: ['a', 'b', 'c', 'd'], grep: [{ source: 'x'.repeat(40), flags: 'gi', from: 'cli' }], files: ['one.ts', 'two.ts'] });
    expect(selectionText(long, 'regression')).toBe(`npm script regression · a, b, c, d · grep ${'x'.repeat(40)} · one.ts, two.ts`);
    expect(selectionText(makeSelection({ source: 'merge', projects: ['a', 'b'], config: null }), null)).toBe('merged reports: a, b');
    expect(selectionText(makeSelection({ source: 'unknown', config: null, notComparable: ['unknown'] }), null)).toBe('not readable');
    expect(selectionText(null, 'x')).toBeNull();
  });

  it('every reason never to compare in words', () => {
    expect(notComparableLabels([...NOT_COMPARABLE_REASONS])).toEqual([
      'LOUPE_RUN_SCOPE=partial',
      '--last-failed',
      '--only-changed',
      'test.only',
      'option unknown to Loupe',
      'interrupted',
      'global timeout reached',
      'stopped by --max-failures',
      'selection not readable',
    ]);
    expect(notComparableLabels(['something-new'])).toEqual(['something-new']);
    expect(notComparableLabels(['unknown-option'])).toEqual(['option unknown to Loupe']);
  });

  it('says, for the verdict, what happened to a run never compared and why it prevents a comparison, for every reason', () => {
    const one = (reason: string, options: string[] = []): string => notComparedText([reason], options);
    expect(NOT_COMPARABLE_REASONS.map((reason) => one(reason))).toEqual([
      'Not compared with earlier runs: LOUPE_RUN_SCOPE=partial was set, which asks never to compare this run.',
      'Not compared with earlier runs: this run reran only the tests that failed before (--last-failed), so its tests depend on the run before.',
      'Not compared with earlier runs: this run ran only the tests of changed files (--only-changed), so its tests depend on the working tree.',
      'Not compared with earlier runs: a test.only or describe.only limited this run to the tests it marks, a choice of the moment.',
      'Not compared with earlier runs: this run used an option unknown to this Loupe, so what it selected is unknown.',
      'Not compared with earlier runs: this run was interrupted, so its results are incomplete.',
      'Not compared with earlier runs: this run stopped at the global timeout, so its results are incomplete.',
      'Not compared with earlier runs: this run stopped at the maximum number of failures (--max-failures), so its results are incomplete.',
      'Not compared with earlier runs: Loupe could not read how this run chose its tests, so it cannot tell which runs chose the same ones.',
    ]);
    expect(one('unknown-option', ['--new-option', '--other'])).toBe(
      'Not compared with earlier runs: this run used an option unknown to this Loupe (--new-option, --other), so what it selected is unknown.',
    );
    expect(one('something-new')).toBe('Not compared with earlier runs: something-new.');
  });

  it('what the dot under a run means, as history.include sets it', () => {
    expect(stripMarkText('full')).toBe(
      'A dot under a run marks a run that run comparisons leave out: another test selection (or none recorded), a run never compared, or a run from the IDE.',
    );
    expect(stripMarkText('all')).toContain("would leave out without history.include 'all'");
  });
});
