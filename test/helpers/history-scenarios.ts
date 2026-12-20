/**
 * Named history scenarios for the renderer's dev server (`?history=<name>`,
 * vite.config.ts): run files built here, derived into the embedded block by
 * the real `deriveEmbedded`, as a report would have it. Deterministic: the
 * same report gives the same block. Node only (the dev server's config), never
 * imported by the renderer.
 */
import { deriveEmbedded, deriveWithinBudget } from '../../src/core/history/embed.js';
import { extract } from '../../src/core/history/runFile.js';
import type { EmbeddedHistory, HistoryRun, HistoryRunFile, HistoryTest, RunNotes } from '../../src/schema/history-v1.js';
import type { NotesFileStatus } from '../../src/schema/notes-v1.js';
import type { LoupeReport, Selection, Stats, TestCase } from '../../src/schema/v2.js';
import { PLAIN_SELECTION, makeRunFile, makeSelection } from './history.js';
import { random, repeatedReport, simulateWindow } from './history-sim.js';

export const HISTORY_SCENARIOS = [
  'none',
  'first-run',
  'second-run',
  'normal',
  'alternating',
  'broken',
  'no-retries',
  'several-streams',
  'version-break',
  'current-partial',
  'all-partial',
  'two-selections',
  'selection-and-full',
  'no-selection',
  'not-comparable',
  'ide',
  'skipped',
  'skipped-some',
  'all-excluded',
  'notes',
  'notes-invalid',
  'notes-and-launch',
  'notes-current',
  'trimmed',
] as const;
export type HistoryScenario = (typeof HISTORY_SCENARIOS)[number];

/** What each scenario shows, for the dev server's message. */
export const SCENARIO_HELP: Record<HistoryScenario, string> = {
  none: 'no history: the block is null',
  'first-run': 'first run of this stream, two other streams known: no test states, nothing to compare yet',
  'second-run': 'the second run of the stream: one earlier run',
  normal: 'a local stream of 20 runs, with a partial, an excluded and an ide run among them',
  alternating: 'normal, every failing test alternating pass and fail',
  broken: 'normal, every failing test passing for 15 runs, then failing for 5',
  'no-retries': 'normal, no retries in any run or now',
  'several-streams': 'normal, plus the latest run of three other streams',
  'version-break': "normal, the 8 oldest runs written with another signature version",
  'current-partial': "normal, the current run partial (the sample's --grep-invert): no earlier run with its selection, no delta",
  'all-partial': 'every run partial (--project chromium-a), the current one too: the same selection, test states and a delta',
  'two-selections':
    'two npm scripts alternating in one stream (regression: --project chromium-a; smoke: --grep @smoke), the current run a regression one: compared with the previous regression run',
  'selection-and-full': 'plain runs and --grep @smoke runs mixed, the current run plain: compared with the previous plain run',
  'no-selection': 'normal, the 12 oldest runs written before selections were recorded: never compared at run level, counted at test level',
  'not-comparable':
    'normal, with a --last-failed run, an interrupted run and a --max-failures run in the window, and the current run timed out (globalTimeout): no delta',
  ide: 'an ide stream: every run from the IDE, the current one too: test states, no delta',
  skipped: 'every run file of the window skipped (written by a newer Loupe): no test states',
  'skipped-some': 'normal, the window shortened to 17 runs by 3 skipped files: test states and the skipped notice',
  'all-excluded': 'every earlier run excluded: no test states',
  notes: 'normal, with loupe.notes.json: run 3 excluded from the file, notes on runs 3, 7 and 15 (one with markup, shown as text)',
  'notes-invalid': 'normal, loupe.notes.json invalid: the verdict notes it, no entry applied',
  'notes-and-launch': 'normal, run 9 excluded at launch and in loupe.notes.json: both reasons, with a note',
  'notes-current': 'normal, loupe.notes.json excludes the current run (a merge job run again): no delta, the current cell excluded',
  trimmed:
    "the sample repeated to 5,000 tests under brief 23's model, two other streams, over the byte budget: the extracts and every run's errors but the newest's left out (the real budget)",
};

const STREAM: HistoryRun['stream'] = { environment: 'default', origin: 'local' };

/** The selection of a plain `playwright test`: the current run's, and every run's by default, as `makeRunFile` has it. */
const PLAIN = PLAIN_SELECTION;
/** `--grep @smoke`: the partial run of the normal stream. */
const SMOKE = makeSelection({ grep: [{ source: '@smoke', flags: 'gi', from: 'cli' }], script: 'smoke' });
const RUNS = 20;
const DAY = 24 * 60 * 60 * 1000;

type Code = HistoryTest['o'] | '-';
/** The code of a test in past run `run` (0 the oldest), from its index among the report's tests. */
type Pattern = (test: TestCase, index: number, run: number) => Code;

/**
 * The default pattern: failing tests in turn still failing, failed again,
 * new failure and new test; one passing test in five fixed; flaky tests
 * flaky now and then; skipped tests skipped.
 */
const normal: Pattern = (test, index, run) => {
  if (test.outcome === 'skipped') return 'S';
  if (test.outcome === 'flaky') return run % 3 === 0 ? 'K' : 'P';
  if (test.outcome === 'passed') return index % 5 === 0 && run === RUNS - 1 ? 'F' : run % 7 === 3 && index % 3 === 0 ? 'K' : 'P';
  switch (index % 4) {
    case 0:
      return run >= RUNS - 3 || run % 6 === 1 ? 'F' : 'P';
    case 1:
      return run === RUNS - 1 ? 'P' : run % 5 === 2 ? 'F' : 'P';
    case 2:
      return 'P';
    default:
      return '-';
  }
};

const failingAs = (failing: (run: number) => Code): Pattern => (test, index, run) => (test.outcome === 'failed' ? failing(run) : normal(test, index, run));

function row(test: TestCase, code: HistoryTest['o'], run: number): HistoryTest {
  const base: HistoryTest = { id: test.id, t: [test.project, test.file, ...test.suitePath, test.title], o: code, d: test.durationMs };
  if (test.repeatEachIndex !== 0) base.r = test.repeatEachIndex;
  if (code !== 'F' && code !== 'K') return base;
  const error = test.attempts.flatMap((attempt) => attempt.errors)[0];
  // Its own error most of the time, another one every fourth run.
  const own = test.errorSignature !== null && run % 4 !== 0;
  // Its extract as the run file writes it: the first lines, flagged xc when shorter than the message.
  const message = own ? (error?.message ?? 'Error') : `Error: connect ECONNREFUSED (run ${run})`;
  const x = extract(message);
  return {
    ...base,
    a: code === 'F' ? 'FF' : 'FP',
    f: [{ i: 0, sig: [own ? (test.errorSignature as string) : `other-${test.id}-${run}`], cat: own ? (error?.category ?? null) : 'Network', x, ...(x === message ? {} : { xc: true as const }), at: null }],
  };
}

interface RunOptions {
  pattern: Pattern;
  /** Run metadata of past run `run`. */
  run?: (run: number) => Partial<HistoryRun>;
  signatureVersion?: (run: number) => number;
  stream?: HistoryRun['stream'];
  count?: number;
}

/** Past runs, newest first as the reader gives them, the newest one a day before the report. */
function pastRuns(report: LoupeReport, { pattern, run: meta = () => ({}), signatureVersion = () => 6, stream = STREAM, count = RUNS }: RunOptions): HistoryRunFile[] {
  const end = Date.parse(report.run.startedAt);
  const files: HistoryRunFile[] = [];
  for (let run = 0; run < count; run++) {
    const tests: HistoryTest[] = [];
    const stats = { total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0 };
    report.tests.forEach((test, index) => {
      const code = pattern(test, index, run);
      if (code === '-') return;
      tests.push(row(test, code, run));
      stats.total++;
      stats[({ P: 'passed', F: 'failed', K: 'flaky', S: 'skipped' } as const)[code]]++;
    });
    const startedAt = new Date(end - (count - run) * DAY + run * 37 * 60 * 1000).toISOString();
    const file = makeRunFile(
      {
        id: `dev-${stream['origin'] ?? 'x'}-${run}`,
        reportRunId: `00000000-0000-4000-8000-${String(run).padStart(12, '0')}`,
        startedAt,
        durationMs: 60_000 + run * 1000,
        status: stats.failed > 0 ? 'failed' : 'passed',
        origin: (stream['origin'] as HistoryRun['origin'] | undefined) ?? 'local',
        stream,
        stats,
        projects: report.projects.map((project) => ({ name: project.name, retries: project.retries })),
        // Uncommitted changes in turn: yes, no, then a run file that does not say (unknown).
        git: { commit: `${(0xabc1230 + run).toString(16)}0000000000000000000000000000000000`.slice(0, 40), branch: 'main', ...(run % 3 === 2 ? {} : { dirty: run % 3 === 0 }) },
        selection: PLAIN,
        ...meta(run),
      },
      tests,
    );
    files.push({ ...file, signatureVersion: signatureVersion(run) });
  }
  return files.reverse();
}

/** The flags of the normal stream: run 5 partial (another selection), run 9 excluded, run 13 from the IDE. */
const mixedRuns = (run: number): Partial<HistoryRun> =>
  run === 5 ? { scope: 'partial', scopeReasons: ['grep'], selection: SMOKE } : run === 9 ? { excluded: { reason: 'staging database restored during the run' } } : run === 13 ? { origin: 'ide' } : {};

/** In the partial run of the normal stream, only the tests that match the grep ran. */
const withGrep = (pattern: Pattern): Pattern => (test, index, run) => (run === 5 && index % 2 === 1 ? '-' : pattern(test, index, run));

const full = (report: LoupeReport): LoupeReport => ({ ...report, run: { ...report.run, scope: 'full', scopeReasons: [], selection: PLAIN } });

/** The report as a partial run with this selection. */
const selected = (report: LoupeReport, selection: Selection, scopeReasons: string[]): LoupeReport => ({ ...report, run: { ...report.run, scope: 'partial', scopeReasons, selection } });

/** A run file with no selection, as Loupe wrote them before selections were recorded. */
const withoutSelection = (file: HistoryRunFile): HistoryRunFile => {
  const { selection: _selection, ...run } = file.run;
  return { ...file, run };
};

/**
 * The report and the block of a scenario. The sample's own run is partial:
 * most scenarios make it full, so that the verdict has a delta.
 */
export function historyScenario(name: HistoryScenario, sample: LoupeReport): { report: LoupeReport; history: EmbeddedHistory | null } {
  let report = full(sample);
  let current: EmbeddedHistory['current'] = { origin: 'local', excluded: null, id: 'current' };
  let runs: HistoryRunFile[] = [];
  let others: HistoryRunFile[] = [];
  let skipped = 0;
  // loupe.notes.json, as the core applies it (masked and cut); run ids of the normal stream are dev-local-<run>.
  let notes = new Map<string, RunNotes>();
  let notesFile: NotesFileStatus = 'absent';
  const stream = (pattern: Pattern, extra: Partial<RunOptions> = {}) => pastRuns(report, { pattern: withGrep(pattern), run: mixedRuns, ...extra });

  switch (name) {
    case 'none':
      return { report: sample, history: null };
    case 'trimmed': {
      // Brief 23's model gives almost every failure its own error: at 5,000 tests the block is twice the budget.
      const big = full(repeatedReport(sample, 5000));
      const window = simulateWindow(big, RUNS, STREAM);
      const streams = [0, 1].map((index) => simulateWindow(big, 1, { environment: `staging-${index}`, origin: 'ci' }, random(100 + index))[0] as HistoryRunFile);
      const options = { include: 'full' as const, stream: STREAM, current, currentRunId: 'current', notes, notesFile, notesPath: 'loupe.notes.json' };
      return { report: big, history: deriveWithinBudget(big, { runs: window, others: streams, skipped: 0 }, options).value };
    }
    case 'first-run':
      // The stream is new; only the other streams have runs (otherwise the block would be null).
      others = [
        pastRuns(report, { pattern: normal, count: 1, stream: { environment: 'staging', origin: 'ci' } }),
        pastRuns(report, { pattern: normal, count: 1, stream: { environment: 'default', origin: 'ide' } }),
      ].map((files) => files[0] as HistoryRunFile);
      break;
    case 'second-run':
      runs = pastRuns(report, { pattern: normal, count: 1 });
      break;
    case 'normal':
      runs = stream(normal);
      break;
    case 'alternating':
      runs = stream(failingAs((run) => (run % 2 === 0 ? 'F' : 'P')));
      break;
    case 'broken':
      runs = stream(failingAs((run) => (run >= RUNS - 5 ? 'F' : 'P')));
      break;
    case 'no-retries': {
      // No retries anywhere, and no test retried now (a retried test counts as retries): each test keeps its last
      // attempt, a flaky one passes.
      const tests = report.tests.map((test) => {
        const last = test.attempts.at(-1);
        return last && test.attempts.length > 1 ? { ...test, outcome: test.outcome === 'flaky' ? ('passed' as const) : test.outcome, attempts: [{ ...last, index: 0 }] } : test;
      });
      const passing = (stats: Stats): Stats => ({ ...stats, passed: stats.passed + stats.flaky, flaky: 0 });
      report = {
        ...report,
        run: { ...report.run, stats: passing(report.run.stats) },
        projects: report.projects.map((project) => ({ ...project, retries: 0, stats: passing(project.stats) })),
        tests,
      };
      runs = stream(normal, { run: (run) => ({ ...mixedRuns(run), projects: report.projects.map((project) => ({ name: project.name, retries: 0 })) }) });
      break;
    }
    case 'several-streams':
      runs = stream(normal);
      others = [
        pastRuns(report, { pattern: normal, count: 1, stream: { environment: 'staging', origin: 'ci' } }),
        pastRuns(report, { pattern: (test, index, run) => (index % 3 === 0 ? '-' : normal(test, index, run)), count: 1, stream: { environment: 'production', origin: 'ci' } }),
        pastRuns(report, { pattern: (test) => (test.outcome === 'failed' ? 'F' : 'P'), count: 1, stream: { environment: 'default', origin: 'ide' } }),
      ].map((files) => files[0] as HistoryRunFile);
      break;
    case 'version-break':
      runs = stream(normal, { signatureVersion: (run) => (run < 8 ? 5 : 6) });
      break;
    case 'current-partial':
      report = sample;
      runs = stream(normal);
      break;
    case 'all-partial': {
      // `--project chromium-a` every time: the other project's tests never ran.
      const project = sample.projects[0]?.name ?? '';
      const only = makeSelection({ projects: [project] });
      report = selected(sample, only, ['project-filter']);
      runs = pastRuns(report, { pattern: (test, index, run) => (test.project === project ? normal(test, index, run) : '-'), run: () => ({ scope: 'partial', scopeReasons: ['project-filter'], selection: only }) });
      break;
    }
    case 'two-selections': {
      // Two npm scripts in one stream: `regression` (--project chromium-a) and `smoke` (--grep @smoke), in turn.
      const project = sample.projects[0]?.name ?? '';
      const regression = makeSelection({ projects: [project], script: 'regression' });
      report = selected(sample, regression, ['project-filter']);
      // The newest run (19) is a smoke run: the previous regression run is the one before it.
      const isRegression = (run: number) => run % 2 === 0;
      runs = pastRuns(report, {
        pattern: (test, index, run) => (isRegression(run) ? (test.project === project ? normal(test, index, run) : '-') : index % 3 === 0 ? normal(test, index, run) : '-'),
        run: (run) => (isRegression(run) ? { scope: 'partial', scopeReasons: ['project-filter'], selection: regression } : { scope: 'partial', scopeReasons: ['grep'], selection: SMOKE }),
      });
      break;
    }
    case 'selection-and-full':
      // Plain runs, with a --grep @smoke run every third run.
      runs = pastRuns(report, {
        pattern: (test, index, run) => (run % 3 === 2 && index % 3 !== 0 ? '-' : normal(test, index, run)),
        run: (run) => (run % 3 === 2 ? { scope: 'partial', scopeReasons: ['grep'], selection: SMOKE } : {}),
      });
      break;
    case 'no-selection':
      // The 12 oldest runs come from a Loupe that did not record selections.
      runs = stream(normal).map((file, index) => (index >= 8 ? withoutSelection(file) : file));
      break;
    case 'not-comparable': {
      const reasons: Record<number, string[]> = { 4: ['last-failed'], 11: ['interrupted'], 17: ['max-failures'] };
      report = { ...report, run: { ...report.run, status: 'timedout', selection: makeSelection({ notComparable: ['timed-out'] }) } };
      runs = stream(normal, {
        run: (run) => {
          const nc = reasons[run];
          return nc === undefined ? mixedRuns(run) : { selection: makeSelection({ notComparable: nc }), ...(nc[0] === 'interrupted' ? { status: 'interrupted' } : {}) };
        },
      });
      break;
    }
    case 'ide': {
      const ide = { environment: 'default', origin: 'ide' };
      current = { origin: 'ide', excluded: null, id: 'current' };
      runs = pastRuns(report, { pattern: normal, stream: ide });
      break;
    }
    case 'skipped':
      skipped = 3;
      break;
    case 'skipped-some':
      // The 3 newest files of the window could not be read: 17 runs left.
      runs = stream(normal).slice(3);
      skipped = 3;
      break;
    case 'all-excluded':
      runs = pastRuns(report, { pattern: normal, run: (run) => ({ excluded: { reason: `maintenance window ${run}` } }) });
      break;
    case 'notes':
      runs = stream(normal);
      notesFile = 'read';
      notes = new Map([
        ['dev-local-3', { notesExcluded: 'Staging was down (VPN)', note: 'Ops restarted the gateway at 14:10; rerun is dev-local-4' }],
        ['dev-local-7', { note: 'First run after the auth refactor' }],
        ['dev-local-15', { note: '<b>Checkout</b> flag on & retries at 2: <script>alert(1)</script> stays text' }],
      ]);
      break;
    case 'notes-invalid':
      runs = stream(normal);
      notesFile = 'invalid';
      break;
    case 'notes-and-launch':
      runs = stream(normal);
      notesFile = 'read';
      notes = new Map([['dev-local-9', { notesExcluded: 'Seed data missing after the restore', note: 'Restore took the whole afternoon' }]]);
      break;
    case 'notes-current':
      runs = stream(normal);
      notesFile = 'read';
      notes = new Map([['current', { notesExcluded: 'Merge job run again on stale blobs', note: 'See the next run' }]]);
      break;
  }
  const streamOfRuns = name === 'ide' ? { environment: 'default', origin: 'ide' } : STREAM;
  return { report, history: deriveEmbedded(report, { runs, others, skipped }, { include: 'full', stream: streamOfRuns, current, currentRunId: 'current', notes, notesFile, notesPath: 'loupe.notes.json' }) };
}
