import { describe, expect, it } from 'vitest';
import { SCOPE_REASONS } from '../src/core/scope.js';
import { ciText, dirtyText, runDetails, scopeText, shardText } from '../src/renderer/runDetails.js';
import { selectionPillText } from '../src/renderer/selection.js';
import type { LoupeReport } from '../src/schema/v2.js';
import { PLAIN_SELECTION, makeSelection } from './helpers/history.js';

type RunPart = Pick<LoupeReport, 'run' | 'generator'>;

function report(run: Partial<LoupeReport['run']> = {}, version = '0.1.0'): RunPart {
  return {
    generator: { name: 'playwright-loupe', version },
    run: {
      scope: 'full',
      scopeReasons: [],
      playwrightVersion: '1.64.0',
      workers: 4,
      shard: null,
      environment: { name: 'staging', ci: false, ciProvider: null, os: 'linux-x64', nodeVersion: 'v22.12.0' },
      git: { commit: null, branch: null, remote: null, dirty: null },
      selection: PLAIN_SELECTION,
      ...run,
    } as LoupeReport['run'],
  };
}

/** Each group as [title, rows], each row as [label, value] or [label, value, full]. */
const groups = (part: RunPart) =>
  runDetails(part).map(({ title, rows }) => [title, rows.map(({ label, value, full }) => (full === undefined ? [label, value] : [label, value, full]))]);

/** The Test selection group of a plain run: every default project, its config, compared, its id. */
const PLAIN_ROWS = [
  ['Projects', 'every default project'],
  ['Config', 'playwright.config.ts'],
  ['Compared', 'with earlier runs of the same selection'],
  ['Id', PLAIN_SELECTION.id],
];

describe('runDetails', () => {
  it('groups the fields in Run, Code, Environment and Test selection, each in order, the commit short with its full hash', () => {
    const part = report({
      git: { commit: '4fe7a5e1c2d3b4a5968778695a4b3c2d1e0f9a8b', branch: 'main', remote: 'https://github.com/o/r', dirty: null },
      environment: { name: 'staging', ci: true, ciProvider: 'github-actions', os: 'linux-x64', nodeVersion: 'v22.12.0' },
      shard: { current: 2, total: 4 },
    });
    expect(groups(part)).toEqual([
      ['Run', [['CI', 'GitHub Actions'], ['Workers', '4'], ['Shard', '2 of 4']]],
      ['Code', [['Commit', '4fe7a5e', '4fe7a5e1c2d3b4a5968778695a4b3c2d1e0f9a8b'], ['Branch', 'main'], ['Repository', 'https://github.com/o/r'], ['Uncommitted changes', 'unknown']]],
      ['Environment', [['Playwright', '1.64.0'], ['Loupe', '0.1.0'], ['Node', 'v22.12.0'], ['OS', 'linux-x64']]],
      ['Test selection', PLAIN_ROWS],
    ]);
  });

  it('hides null and empty values, and a group left without any field', () => {
    const part = report(
      {
        playwrightVersion: '',
        git: { commit: null, branch: '  ', remote: null, dirty: null },
        environment: { name: null, ci: false, ciProvider: null, os: '', nodeVersion: '' },
      },
      '',
    );
    // No Code group, no Environment group: every field is empty.
    expect(groups(part)).toEqual([
      ['Run', [['CI', 'No'], ['Workers', '4']]],
      ['Test selection', PLAIN_ROWS],
    ]);
    // The environment name stays in the header only.
    expect(runDetails(report()).flatMap((group) => group.rows.map((row) => row.label))).not.toContain('Environment');
  });

  it('shows the scope only when the selection could not be read, which the Test selection group cannot say', () => {
    const unknown = makeSelection({ source: 'unknown', config: null, notComparable: ['unknown'] });
    expect(groups(report({ scope: 'partial', scopeReasons: ['grep'], selection: unknown }))[0]).toEqual(['Run', [['Scope', 'Partial run: grep filter'], ['CI', 'No'], ['Workers', '4']]]);
    expect(groups(report({ selection: unknown }))[0]).toEqual(['Run', [['Scope', 'Full run'], ['CI', 'No'], ['Workers', '4']]]);
    // A read selection, partial or not: no scope row.
    for (const selection of [PLAIN_SELECTION, makeSelection({ projects: ['app'] }), makeSelection({ source: 'merge', projects: ['a'], config: null })]) {
      expect(runDetails(report({ scope: 'partial', scopeReasons: ['project-filter'], selection })).flatMap((group) => group.rows.map((row) => row.label))).not.toContain('Scope');
    }
  });

  it('says whether the tree had uncommitted changes, in words, after the commit it is about', () => {
    const code = (dirty: boolean | null) => groups(report({ git: { commit: '4fe7a5e1c2d3b4a5968778695a4b3c2d1e0f9a8b', branch: null, remote: null, dirty } }))[1];
    expect(code(true)).toEqual(['Code', [['Commit', '4fe7a5e', '4fe7a5e1c2d3b4a5968778695a4b3c2d1e0f9a8b'], ['Uncommitted changes', 'yes']]]);
    expect(code(false)?.[1]).toContainEqual(['Uncommitted changes', 'no']);
    // Loupe could not tell: said, never left out, never "no".
    expect(code(null)?.[1]).toContainEqual(['Uncommitted changes', 'unknown']);
  });

  it('says nothing of uncommitted changes without a commit: they would be about nothing', () => {
    for (const dirty of [true, false, null]) {
      expect(runDetails(report({ git: { commit: null, branch: 'main', remote: null, dirty } })).flatMap((group) => group.rows.map((row) => row.label))).not.toContain('Uncommitted changes');
    }
  });

  it('keeps a group with a single field', () => {
    const part = report({ git: { commit: null, branch: 'main', remote: null, dirty: null } });
    expect(groups(part)[1]).toEqual(['Code', [['Branch', 'main']]]);
  });
});

describe('dirtyText', () => {
  it('is yes, no, or unknown when the report could not tell or a run file did not say', () => {
    expect([true, false, null, undefined].map(dirtyText)).toEqual(['yes', 'no', 'unknown', 'unknown']);
  });
});

describe('scopeText', () => {
  it('says full or partial, with the reasons of a partial run', () => {
    expect(scopeText('full', [])).toBe('Full run');
    expect(scopeText('partial', [])).toBe('Partial run');
    expect(scopeText('partial', ['grep', 'project-filter'])).toBe('Partial run: grep filter, project filter');
    expect(scopeText('partial', ['something-new'])).toBe('Partial run: something-new');
  });
});

describe('selectionPillText', () => {
  const pill = (selection = PLAIN_SELECTION, scopeReasons: string[] = [], scope: 'full' | 'partial' = scopeReasons.length > 0 ? 'partial' : 'full') =>
    selectionPillText({ scope, scopeReasons, selection })?.full ?? null;

  it('none for a run nothing selected, an npm script alone included', () => {
    expect(pill()).toBeNull();
    expect(pill(makeSelection({ script: 'test' }))).toBeNull();
    // A merge's projects are those of its blobs, not a choice.
    expect(pill(makeSelection({ source: 'merge', projects: ['a', 'b'], config: null }))).toBeNull();
  });

  it('the npm script first, then projects, greps, files and options, in the order of the selection', () => {
    const selection = makeSelection({
      script: 'regression',
      projects: ['app', 'webhooks'],
      grep: [{ source: '@regression', flags: 'gi', from: 'cli' }],
      grepInvert: [{ source: '@slow', flags: 'i', from: 'config' }],
      files: ['tests/cart.spec.ts'],
      browser: 'firefox',
      noDeps: true,
      repeatEach: 3,
      shard: { current: 2, total: 4 },
    });
    expect(pill(selection, ['project-filter', 'grep', 'file-filter', 'shard'])).toBe(
      'Selection: regression · app, webhooks · grep @regression · grep-invert @slow · tests/cart.spec.ts · browser firefox · no dependencies · repeat each 3 · shard 2 of 4',
    );
    expect(selectionPillText({ scope: 'partial', scopeReasons: ['project-filter'], selection })?.short).toBe('Selection');
  });

  it('a long selection short: two projects then +N, a long grep, script or file cut with …, several files counted', () => {
    const long = 'x'.repeat(40);
    const selection = makeSelection({
      script: long,
      projects: ['a', 'b', 'c', 'd', 'e'],
      grep: [{ source: long, flags: 'gi', from: 'cli' }],
      files: ['one.spec.ts', 'two.spec.ts'],
    });
    const cut = `${'x'.repeat(29)}…`;
    expect(pill(selection, ['project-filter'])).toBe(`Selection: ${cut} · a, b +3 · grep ${cut} · 2 files`);
    // Three projects are shown whole.
    expect(pill(makeSelection({ projects: ['a', 'b', 'c'] }), ['project-filter'])).toBe('Selection: a, b, c');
    expect(pill(makeSelection({ files: [long] }), ['file-filter'])).toBe(`Selection: ${cut}`);
  });

  it('scope reasons the parts do not say follow them: --last-failed, test.only, LOUPE_RUN_SCOPE, an unknown option, --list', () => {
    expect(pill(PLAIN_SELECTION, ['last-failed'])).toBe('Selection: --last-failed');
    expect(pill(makeSelection({ projects: ['app'] }), ['project-filter', 'only'])).toBe('Selection: app · test.only');
    expect(pill(PLAIN_SELECTION, ['env', 'unknown-option', 'list'])).toBe('Selection: LOUPE_RUN_SCOPE=partial · option unknown to Loupe · --list (no test ran)');
    expect(pill(PLAIN_SELECTION, ['something-new'])).toBe('Selection: something-new');
  });

  it('a partial run whose selection says nothing (unreadable): its reasons; without any, Selection alone', () => {
    const unknown = makeSelection({ source: 'unknown', config: null, notComparable: ['unknown'] });
    expect(pill(unknown, ['grep', 'project-filter'])).toBe('Selection: grep filter · project filter');
    expect(pill(unknown, [], 'partial')).toBe('Selection');
    // An IDE run, unknown and full: no pill.
    expect(pill(unknown)).toBeNull();
  });

  it('covers every scope reason the core detects', () => {
    for (const reason of SCOPE_REASONS) expect(scopeText('partial', [reason])).not.toBe(`Partial run: ${reason}`);
  });
});

describe('the Test selection group of Run details', () => {
  const rows = (selection = PLAIN_SELECTION) => groups(report({ selection })).find(([title]) => title === 'Test selection')?.[1];

  it('every part set, whole, each grep with where it comes from and its flags when not gi, the id in monospace', () => {
    const selection = makeSelection({
      script: 'regression',
      projects: ['app', 'webhooks', 'admin', 'billing'],
      noDeps: true,
      grep: [{ source: '@regression', flags: 'gi', from: 'cli' }, { source: '@e2e', flags: 'i', from: 'config' }],
      grepInvert: [{ source: '@slow', flags: 'gi', from: 'cli' }],
      files: ['tests/a.spec.ts', 'tests/b.spec.ts:12'],
      testList: 'lists/smoke.txt',
      testListInvert: 'lists/quarantine.txt',
      browser: 'webkit',
      repeatEach: 2,
      shard: { current: 1, total: 3 },
      unknownOptions: ['--new-option'],
      notComparable: ['unknown-option', 'interrupted'],
    });
    expect(rows(selection)).toEqual([
      ['npm script', 'regression'],
      ['Projects', 'admin, app, billing, webhooks'],
      ['Dependencies', 'not run (--no-deps)'],
      ['Grep', '@regression (command line); /@e2e/i (config)'],
      ['Grep invert', '@slow (command line)'],
      ['Files', 'tests/a.spec.ts, tests/b.spec.ts:12'],
      ['Test list', 'lists/smoke.txt'],
      ['Test list invert', 'lists/quarantine.txt'],
      ['Browser', 'webkit'],
      ['Repeat each', '2'],
      ['Shard', '1 of 3'],
      ['Config', 'playwright.config.ts'],
      ['Unknown options', '--new-option'],
      ['Compared', 'never: option unknown to Loupe, interrupted'],
      ['Id', selection.id],
    ]);
    const id = runDetails(report({ selection })).flatMap((group) => group.rows).find((row) => row.label === 'Id');
    expect(id).toEqual({ label: 'Id', value: selection.id, code: true });
  });

  it('a merged run: read from merged reports, its projects; an unreadable one: no projects, no id', () => {
    expect(rows(makeSelection({ source: 'merge', projects: ['a', 'b'], config: null }))?.slice(0, 2)).toEqual([
      ['Read from', 'merged reports'],
      ['Projects', 'a, b'],
    ]);
    expect(rows(makeSelection({ source: 'unknown', config: null, notComparable: ['unknown'] }))).toEqual([['Compared', 'never: selection not readable']]);
  });
});

describe('ciText', () => {
  it('names the provider, or says Yes / No', () => {
    expect(ciText(true, 'gitlab')).toBe('GitLab CI');
    expect(ciText(true, 'some-ci')).toBe('some-ci');
    expect(ciText(true, null)).toBe('Yes');
    expect(ciText(false, null)).toBe('No');
  });
});

describe('shardText', () => {
  it('formats the shard, null without one', () => {
    expect(shardText({ current: 2, total: 4 })).toBe('2 of 4');
    expect(shardText(null)).toBeNull();
  });
});
