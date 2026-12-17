import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LoupeReport } from '../src/schema/v2.js';
import { analyzeHistory, decodeHistory, indexHistory, type HistoryAnalysis } from '../src/shared/history.js';
import { HISTORY_SCENARIOS, historyScenario, type HistoryScenario } from './helpers/history-scenarios.js';

/** The dev server's scenarios (`?history=<name>`) show what their names say. */
const sample = JSON.parse(readFileSync(new URL('../src/renderer/dev/sample.json', import.meta.url), 'utf8')) as LoupeReport;

function analysis(name: HistoryScenario): HistoryAnalysis {
  const { report, history } = historyScenario(name, sample);
  // As the renderer reads it: through JSON, checked against the report.
  const block = decodeHistory(JSON.parse(JSON.stringify(history)), report.tests.length);
  if (block === null) throw new Error(`${name}: no history`);
  return analyzeHistory(block, report);
}

const stateTotal = (result: HistoryAnalysis) => Object.values(result.counts).reduce((sum, count) => sum + count, 0);
const failing = (result: HistoryAnalysis, report: LoupeReport) => result.tests.filter((_, index) => report.tests[index]?.outcome === 'failed');

describe('dev history scenarios', () => {
  it('every scenario but "none" gives a block the renderer accepts; "none" gives null', () => {
    expect(historyScenario('none', sample).history).toBeNull();
    for (const name of HISTORY_SCENARIOS.filter((scenario) => scenario !== 'none')) expect(() => analysis(name), name).not.toThrow();
  });

  it('normal: every state, a delta, flagged runs in the window', () => {
    const result = analysis('normal');
    expect(Object.entries(result.counts).filter(([, count]) => count === 0)).toEqual([]);
    expect(result.delta).not.toBeNull();
    expect(result.history.runs).toHaveLength(20);
    expect(result.history.runs.map((run) => [run.scope, run.excluded !== null, run.origin]).filter(([scope, excluded, origin]) => scope === 'partial' || excluded || origin === 'ide')).toHaveLength(3);
  });

  it('first run of a stream: no test states; second run: one earlier run, test states', () => {
    const first = analysis('first-run');
    expect([first.history.runs.length, first.history.others.length, first.statesShown, first.noStates, stateTotal(first)]).toEqual([0, 2, false, 'first-run', 0]);
    const second = analysis('second-run');
    expect([second.history.runs.length, second.statesShown, stateTotal(second) > 0]).toEqual([1, true, true]);
  });

  it('broken: one status change for every failing test that ran before; alternating: many', () => {
    const report = historyScenario('broken', sample).report;
    expect(new Set(failing(analysis('broken'), report).map((test) => test.counters.statusChanges))).toEqual(new Set([1]));
    expect(Math.min(...failing(analysis('alternating'), report).map((test) => test.counters.statusChanges))).toBeGreaterThanOrEqual(9);
  });

  it('no-retries: every test has the line; normal: none (the sample has retries)', () => {
    expect(analysis('no-retries').tests.every((test) => test.noRetries)).toBe(true);
    expect(analysis('normal').tests.some((test) => test.noRetries)).toBe(false);
  });

  it('several streams: three others', () => {
    expect(analysis('several-streams').history.others).toHaveLength(3);
  });

  it('version break: errors before a date are not compared', () => {
    expect(analysis('version-break').signatureBreak).toEqual({ before: analysis('version-break').history.runs[8]?.startedAt });
  });

  it('current run partial, with a selection no earlier run has: no delta, test states', () => {
    const result = analysis('current-partial');
    expect([result.noDelta, result.statesShown, stateTotal(result) > 0]).toEqual(['no-earlier-run', true, true]);
  });

  it('a stream of runs with one selection, partial: test states and a delta; an ide stream: test states, no delta', () => {
    const partial = analysis('all-partial');
    expect([partial.noDelta, partial.delta?.previous.id, partial.statesShown, stateTotal(partial) > 0]).toEqual([null, 'dev-local-19', true, true]);
    const ide = analysis('ide');
    expect([ide.noDelta, ide.statesShown, stateTotal(ide) > 0]).toEqual(['current-ide', true, true]);
  });

  it('skipped: an empty window with 3 skipped files, no test states; all excluded: no test states', () => {
    const skipped = analysis('skipped');
    expect([skipped.history.runs.length, skipped.skipped, skipped.statesShown, skipped.noStates, stateTotal(skipped)]).toEqual([0, 3, false, 'all-skipped', 0]);
    expect([analysis('all-excluded').statesShown, analysis('all-excluded').noStates]).toEqual([false, 'all-excluded']);
  });

  it('skipped-some: a window shortened to 17 runs, test states and the skipped count', () => {
    const result = analysis('skipped-some');
    expect([result.history.runs.length, result.skipped, result.statesShown, stateTotal(result) > 0]).toEqual([17, 3, true, true]);
  });

  it('two selections alternating: compared with the previous run of the same selection, the other one flagged', () => {
    const { report } = historyScenario('two-selections', sample);
    const result = analysis('two-selections');
    expect(result.history.selections).toHaveLength(2);
    // The newest run (19) is a smoke run: skipped.
    expect(result.delta?.previous.id).toBe('dev-local-18');
    const regression = (run: number) => run % 2 === 0;
    expect(result.history.runs.map((run) => run.script)).toEqual(Array.from({ length: 20 }, (_, run) => (regression(run) ? 'regression' : 'smoke')));
    const { flags } = indexHistory(result.history, report.run.selection.id);
    expect(flags.map((list) => list.join())).toEqual(Array.from({ length: 20 }, (_, run) => (regression(run) ? '' : 'other-selection')));
  });

  it('a selection mixed with plain runs: the current plain run compared with the previous plain run', () => {
    const { report } = historyScenario('selection-and-full', sample);
    const result = analysis('selection-and-full');
    expect(result.delta?.previous.id).toBe('dev-local-19');
    const { flags } = indexHistory(result.history, report.run.selection.id);
    expect(flags.flatMap((list, run) => (list.includes('other-selection') ? [run] : []))).toEqual([2, 5, 8, 11, 14, 17]);
  });

  it('files without a selection: never compared at run level, counted at test level', () => {
    const { report, history } = historyScenario('no-selection', sample);
    const result = analysis('no-selection');
    expect(result.history.runs.map((run) => run.sel === null)).toEqual(Array.from({ length: 20 }, (_, run) => run < 12));
    expect(indexHistory(result.history, report.run.selection.id).flags.slice(0, 12).every((flags) => flags.includes('no-selection'))).toBe(true);
    expect(result.delta?.previous.id).toBe('dev-local-19');
    // Every file without a selection: no delta, the same states.
    if (history === null) throw new Error('no history');
    const none = analyzeHistory({ ...history, runs: history.runs.map((run) => ({ ...run, sel: null })), selections: [] }, report);
    expect([none.noDelta, none.statesShown, none.counts]).toEqual(['no-earlier-run', true, result.counts]);
  });

  it('never comparable runs: flagged in the window, and a timed-out current run has no delta', () => {
    const { report } = historyScenario('not-comparable', sample);
    const result = analysis('not-comparable');
    expect(result.noDelta).toBe('current-not-comparable');
    expect(result.history.runs.filter((run) => run.nc !== undefined).map((run) => [run.id, run.nc])).toEqual([
      ['dev-local-4', ['last-failed']],
      ['dev-local-11', ['interrupted']],
      ['dev-local-17', ['max-failures']],
    ]);
    // They have the plain selection's id: only their reason keeps them out.
    const { flags } = indexHistory(result.history, report.run.selection.id);
    expect([4, 11, 17].map((run) => flags[run])).toEqual([['not-comparable'], ['not-comparable'], ['not-comparable']]);
  });
});
