import { describe, expect, it } from 'vitest';
import {
  detectScopeReasons,
  knownOptions,
  optionKind,
  optionRole,
  parseScopeOverride,
  parseTestCommand,
  resolveScope,
  type ScopeInput,
} from '../src/core/scope.js';

const BIN = ['/usr/bin/node', '/repo/node_modules/.bin/playwright'];

const PROJECTS = [
  { name: 'setup', dependencies: [], teardown: 'cleanup' },
  { name: 'cleanup', dependencies: [] },
  { name: 'chromium', dependencies: ['setup'] },
  { name: 'firefox', dependencies: ['setup'] },
];
const ALL = PROJECTS.map((project) => project.name);

function input(args: string[], overrides: Partial<ScopeInput> = {}): ScopeInput {
  return {
    argv: [...BIN, ...args],
    configGrep: false,
    shard: false,
    projects: PROJECTS,
    filteredProjects: ALL,
    nonDefaultProjects: [],
    runProjects: ALL,
    only: false,
    ...overrides,
  };
}

describe('parseTestCommand', () => {
  it('returns null for other commands', () => {
    expect(parseTestCommand([...BIN, 'merge-reports', 'blobs'])).toBeNull();
    expect(parseTestCommand(BIN)).toBeNull();
  });

  it('collects positional filters and skips option values', () => {
    const command = parseTestCommand([...BIN, 'test', '-c', 'e2e.config.ts', '--workers', '4', 'login', 'cart.spec.ts:12']);
    expect(command?.filters).toEqual(['login', 'cart.spec.ts:12']);
    expect([...(command?.options ?? [])]).toEqual(['-c', '--workers']);
  });

  it('handles --option=value and attached short values', () => {
    const command = parseTestCommand([...BIN, 'test', '--grep=@smoke', '-gcheckout', '--reporter=list']);
    expect(command?.filters).toEqual([]);
    expect(command?.options).toEqual(new Set(['--grep', '-g', '--reporter']));
  });

  it('treats flags as taking no value', () => {
    expect(parseTestCommand([...BIN, 'test', '--headed', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
    expect(parseTestCommand([...BIN, 'test', '-x', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
  });

  it('records options it does not know by name, and never reads the token after one as a file filter', () => {
    const command = parseTestCommand([...BIN, 'test', '--some-future-option', 's3cr3t', 'b.spec.ts', '--other=x', '--some-future-option']);
    expect(command?.filters).toEqual(['b.spec.ts']);
    expect(command?.unknown).toEqual(['--some-future-option', '--other']);
    expect(command?.values.size).toBe(0);
    // An option after it is still read.
    expect(parseTestCommand([...BIN, 'test', '--some-future-option', '--grep', 'x'])?.values.get('--grep')).toEqual(['x']);
  });

  it('keeps the values of the options, under their long name, in command-line order', () => {
    const command = parseTestCommand([...BIN, 'test', '-g', '@a', '--project', 'app', 'hooks', '--grep=@b', '-G@slow', '--project=api', '-c', 'e2e.config.ts', '--headed', 'login']);
    expect(command?.values).toEqual(
      new Map([
        ['--grep', ['@a', '@b']],
        ['--project', ['app', 'hooks', 'api']],
        ['--grep-invert', ['@slow']],
        ['--config', ['e2e.config.ts']],
      ]),
    );
    expect(command?.filters).toEqual(['login']);
  });

  it('reads -gv as --grep-invert on Playwright 1.52 and 1.53, as -g v from 1.54', () => {
    for (const version of ['1.52.0', '1.53.2']) {
      const command = parseTestCommand([...BIN, 'test', '-gv', '@flaky', 'a.spec.ts'], version);
      expect(command?.values.get('--grep-invert'), version).toEqual(['@flaky']);
      expect(command?.filters, version).toEqual(['a.spec.ts']);
    }
    for (const version of ['1.54.0', '1.66.0', undefined]) {
      const command = parseTestCommand([...BIN, 'test', '-gv', '@flaky'], version);
      expect(command?.values.get('--grep'), version).toEqual(['v']);
      expect(command?.values.has('--grep-invert'), version).toBe(false);
      expect(command?.filters, version).toEqual(['@flaky']);
    }
  });

  it('knows the role of each option in the selection', () => {
    expect(optionRole('--project')).toBe('select');
    expect(optionRole('-gv')).toBe('select');
    expect(optionRole('--last-failed')).toBe('state');
    expect(optionRole('--only-changed')).toBe('state');
    expect(optionRole('--workers')).toBe('none');
    expect(optionRole('--some-future-option')).toBeNull();
    for (const name of knownOptions()) expect(optionRole(name), name).not.toBeNull();
  });

  it.each([
    ['--add-reporter', 'dot'],
    ['--last-failed-file', 'results/.last-run.json'],
    ['--run-agents', 'missing'],
    ['-G', '@slow'],
  ])('skips the value of %s (1.60 to 1.63)', (option, value) => {
    const command = parseTestCommand([...BIN, 'test', option, value, 'a.spec.ts']);
    expect(command?.filters).toEqual(['a.spec.ts']);
    expect(command?.options).toEqual(new Set([option]));
  });

  it('gives optional values to --only-changed, --shuffle and --update-snapshots like commander does', () => {
    expect(parseTestCommand([...BIN, 'test', '--only-changed', 'main'])?.filters).toEqual([]);
    expect(parseTestCommand([...BIN, 'test', '--only-changed', '--headed', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
    expect(parseTestCommand([...BIN, 'test', '-u', 'all'])?.filters).toEqual([]);
    // `--shuffle nomatch` runs every test, with the seed `nomatch`.
    expect(parseTestCommand([...BIN, 'test', '--shuffle', 'nomatch'])?.filters).toEqual([]);
    expect(parseTestCommand([...BIN, 'test', '--shuffle', '--headed', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
  });

  it('gives --debug its mode only when the next token is one, as on every version', () => {
    expect(parseTestCommand([...BIN, 'test', '--debug', 'cli', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
    expect(parseTestCommand([...BIN, 'test', '--debug', 'inspector'])?.filters).toEqual([]);
    // A flag before 1.60; from 1.60 commander rejects a token that is not a mode.
    expect(parseTestCommand([...BIN, 'test', '--debug', 'a.spec.ts'])?.filters).toEqual(['a.spec.ts']);
  });

  it('knows how each option is parsed', () => {
    expect(optionKind('--add-reporter')).toBe('value');
    expect(optionKind('--project')).toBe('variadic');
    expect(optionKind('--shuffle')).toBe('optional');
    expect(optionKind('--debug')).toBe('choice');
    expect(optionKind('-x')).toBe('flag');
    expect(optionKind('--some-future-option')).toBeNull();
  });

  it('gives --project every following value like commander does', () => {
    expect(parseTestCommand([...BIN, 'test', '--project', 'a', 'b', '--headed', 'c.spec.ts'])?.filters).toEqual(['c.spec.ts']);
    expect(parseTestCommand([...BIN, 'test', '--project', 'a', 'b'])?.filters).toEqual([]);
    // The = form takes a single value.
    expect(parseTestCommand([...BIN, 'test', '--project=a', 'b.spec.ts'])?.filters).toEqual(['b.spec.ts']);
    expect(parseTestCommand([...BIN, 'test', '--project', 'a', '--', 'b.spec.ts'], '1.57.0')?.filters).toEqual(['b.spec.ts']);
  });

  it('treats everything after -- as filters before Playwright 1.61, and as nothing from 1.61', () => {
    expect(parseTestCommand([...BIN, 'test', '--', '--weird-file.spec.ts'], '1.60.0')?.filters).toEqual(['--weird-file.spec.ts']);
    for (const version of ['1.61.0', '1.66.0', undefined]) {
      const command = parseTestCommand([...BIN, 'test', 'a.spec.ts', '--', 'b.spec.ts', '--grep', 'x'], version);
      expect(command?.filters, version).toEqual(['a.spec.ts']);
      expect(command?.values.size, version).toBe(0);
    }
  });
});

describe('detectScopeReasons', () => {
  it('reports nothing for a plain run', () => {
    expect(detectScopeReasons(input(['test']))).toEqual([]);
    expect(detectScopeReasons(input(['test', '--workers', '2', '--retries=2', '--reporter', 'list', '--headed']))).toEqual([]);
  });

  it('detects file filters', () => {
    expect(detectScopeReasons(input(['test', 'tests/login.spec.ts']))).toEqual(['file-filter']);
    expect(detectScopeReasons(input(['test', 'login:12']))).toEqual(['file-filter']);
  });

  it('detects CLI grep and grep-invert', () => {
    expect(detectScopeReasons(input(['test', '-g', '@smoke']))).toEqual(['grep']);
    expect(detectScopeReasons(input(['test', '--grep-invert', '@slow']))).toEqual(['grep']);
    expect(detectScopeReasons(input(['test', '-G', '@slow']))).toEqual(['grep']);
    expect(detectScopeReasons(input(['test', '-G@slow']))).toEqual(['grep']);
  });

  it('keeps a run full when only options that select nothing take values', () => {
    expect(detectScopeReasons(input(['test', '--add-reporter', 'dot', '--last-failed-file', 'a.json', '--run-agents', 'none', '--shuffle', '42', '--debug', 'cli']))).toEqual([]);
  });

  it('detects a grep from the config file', () => {
    expect(detectScopeReasons(input(['test'], { configGrep: true }))).toEqual(['grep']);
  });

  it('detects a project filter from filteredProjects, dependencies and teardowns included', () => {
    // chromium pulls setup, which pulls its teardown: firefox is left out.
    expect(detectScopeReasons(input(['test', '--project', 'chromium'], { filteredProjects: ['chromium'] }))).toEqual([
      'project-filter',
    ]);
    // Every project runs: no filter in effect.
    expect(
      detectScopeReasons(input(['test', '--project', 'chromium', '--project', 'firefox'], {
        filteredProjects: ['chromium', 'firefox'],
      })),
    ).toEqual([]);
  });

  it('does not count dependencies and teardowns as running under --no-deps', () => {
    const projects = [
      { name: 'setup', dependencies: [], teardown: 'cleanup' },
      { name: 'cleanup', dependencies: [] },
      { name: 'chromium', dependencies: ['setup'] },
    ];
    // Without --no-deps, chromium pulls setup and cleanup: every project runs.
    expect(detectScopeReasons(input(['test', '--project', 'chromium'], { projects, filteredProjects: ['chromium'] }))).toEqual(
      [],
    );
    // What Playwright 1.64 passes: dependencies unchanged, filteredProjects without them.
    expect(
      detectScopeReasons(input(['test', '--project', 'chromium', '--no-deps'], { projects, filteredProjects: ['chromium'] })),
    ).toEqual(['project-filter']);
    // Before 1.64, the projects present in the run already leave them out.
    expect(
      detectScopeReasons(input(['test', '--project', 'chromium', '--no-deps'], {
        projects,
        filteredProjects: undefined,
        runProjects: ['chromium'],
      })),
    ).toEqual(['project-filter']);
    // --no-deps alone: every project is selected and runs.
    expect(detectScopeReasons(input(['test', '--no-deps'], { projects, filteredProjects: ['setup', 'cleanup', 'chromium'] }))).toEqual(
      [],
    );
  });

  it('takes the default projects as the reference for a full run', () => {
    const projects = [...PROJECTS, { name: 'nightly', dependencies: ['setup'] }];
    const base = { projects, nonDefaultProjects: ['nightly'] };
    // What Playwright 1.64 passes for a plain run: nightly is not selected.
    expect(detectScopeReasons(input(['test'], { ...base, filteredProjects: ALL }))).toEqual([]);
    expect(detectScopeReasons(input(['test', '--project', 'nightly'], { ...base, filteredProjects: ['nightly'] }))).toEqual([
      'project-filter',
    ]);
    expect(
      detectScopeReasons(input(['test', '--project', 'chromium', 'firefox', 'nightly'], {
        ...base,
        filteredProjects: ['chromium', 'firefox', 'nightly'],
      })),
    ).toEqual([]);
  });

  it('treats a plain run as covering the default projects when their flags are unavailable', () => {
    const projects = [...PROJECTS, { name: 'nightly', dependencies: [] }];
    const base = { projects, nonDefaultProjects: undefined };
    expect(detectScopeReasons(input(['test'], { ...base, filteredProjects: ALL }))).toEqual([]);
    // With --project, every configured project is the reference.
    expect(detectScopeReasons(input(['test', '--project', 'chromium', 'firefox'], { ...base, filteredProjects: ['chromium', 'firefox'] }))).toEqual(
      ['project-filter'],
    );
  });

  it('falls back to the projects present in the run when filteredProjects is unavailable', () => {
    const base = { filteredProjects: undefined };
    expect(
      detectScopeReasons(input(['test', '--project', 'chromium'], { ...base, runProjects: ['setup', 'cleanup', 'chromium'] })),
    ).toEqual(['project-filter']);
    expect(detectScopeReasons(input(['test', '--project', '*'], { ...base, runProjects: ALL }))).toEqual([]);
    // Without --project, missing projects (e.g. pruned by grep) are not a project filter.
    expect(detectScopeReasons(input(['test'], { ...base, runProjects: ['chromium'] }))).toEqual([]);
  });

  it('makes a run with an option Loupe does not know partial, without a file filter', () => {
    expect(detectScopeReasons(input(['test', '--some-future-option', 'value']))).toEqual(['unknown-option']);
    expect(detectScopeReasons(input(['test', '--some-future-option', 'value', 'a.spec.ts']))).toEqual(['file-filter', 'unknown-option']);
  });

  it('reads the command line as the Playwright version of the run does', () => {
    expect(detectScopeReasons(input(['test', '-gv', '@flaky'], { version: '1.52.0' }))).toEqual(['grep']);
    expect(detectScopeReasons(input(['test', '-gv', '@flaky'], { version: '1.54.0' }))).toEqual(['file-filter', 'grep']);
    expect(detectScopeReasons(input(['test', '--', 'a.spec.ts'], { version: '1.57.0' }))).toEqual(['file-filter']);
    expect(detectScopeReasons(input(['test', '--', 'a.spec.ts'], { version: '1.61.0' }))).toEqual([]);
  });

  it('detects --last-failed, --only-changed and test lists', () => {
    expect(detectScopeReasons(input(['test', '--last-failed']))).toEqual(['last-failed']);
    expect(detectScopeReasons(input(['test', '--only-changed=main']))).toEqual(['only-changed']);
    expect(detectScopeReasons(input(['test', '--test-list', 'list.txt']))).toEqual(['test-list']);
  });

  it('detects test.only and sharding', () => {
    expect(detectScopeReasons(input(['test'], { only: true }))).toEqual(['only']);
    expect(detectScopeReasons(input(['test', '--shard', '1/2'], { shard: true }))).toEqual(['shard']);
  });

  it('detects a listing that runs nothing', () => {
    expect(detectScopeReasons(input(['test', '--list']))).toEqual(['list']);
  });

  it('reports every reason in a stable order', () => {
    expect(
      detectScopeReasons(input(['test', '--last-failed', '-g', 'x', 'a.spec.ts'], { only: true, shard: true })),
    ).toEqual(['file-filter', 'grep', 'last-failed', 'only', 'shard']);
  });

  it('ignores the command line of merge-reports', () => {
    expect(detectScopeReasons(input(['merge-reports', '--reporter', 'x', 'blobs']))).toEqual([]);
  });

  it('treats the empty filteredProjects of merge-reports as unknown', () => {
    // What Playwright 1.64 passes to reporters under merge-reports.
    expect(detectScopeReasons({ ...input([]), argv: [], filteredProjects: [], runProjects: ['chromium'] })).toEqual([]);
  });
});

describe('scope override', () => {
  it('accepts full and partial, ignores empty values', () => {
    expect(parseScopeOverride(undefined)).toBeNull();
    expect(parseScopeOverride('')).toBeNull();
    expect(parseScopeOverride(' full ')).toBe('full');
    expect(parseScopeOverride('partial')).toBe('partial');
  });

  it('rejects anything else with an explicit message', () => {
    expect(() => parseScopeOverride('Full')).toThrow('Loupe: invalid LOUPE_RUN_SCOPE="Full". Expected "full" or "partial".');
    expect(() => parseScopeOverride('yes')).toThrow(/LOUPE_RUN_SCOPE/);
  });

  it('defaults to full when nothing was detected', () => {
    expect(resolveScope([], null)).toEqual({ scope: 'full', scopeReasons: [] });
  });

  it('is partial when something was detected', () => {
    expect(resolveScope(['grep'], null)).toEqual({ scope: 'partial', scopeReasons: ['grep'] });
  });

  it('lets the override win', () => {
    expect(resolveScope(['grep'], 'full')).toEqual({ scope: 'full', scopeReasons: [] });
    expect(resolveScope([], 'partial')).toEqual({ scope: 'partial', scopeReasons: ['env'] });
    expect(resolveScope(['grep'], 'partial')).toEqual({ scope: 'partial', scopeReasons: ['env', 'grep'] });
  });
});
