import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { knownOptions, optionRole, parseTestCommand, type ProjectRef } from '../src/core/scope.js';
import { schema } from './helpers/schema.js';
import {
  MAX_SCRIPT,
  cliPattern,
  configPatterns,
  filterResolver,
  matchProjects,
  normaliseFilter,
  readSelection,
  UNREADABLE_SELECTION_WARNING,
  scriptLabel,
  sealSelection,
  selectionWarnings,
  truncationReasons,
  unknownOptionsWarning,
  unknownSelection,
  type FileResolver,
  type Selection,
  type SelectionInput,
} from '../src/core/selection.js';

const BIN = ['/usr/bin/node', '/repo/node_modules/.bin/playwright'];

const PROJECTS: ProjectRef[] = [
  { name: 'setup', dependencies: [], teardown: 'cleanup' },
  { name: 'cleanup', dependencies: [] },
  { name: 'app', dependencies: ['setup'] },
  { name: 'app-mobile', dependencies: ['setup'] },
  { name: 'webhooks', dependencies: [] },
  { name: 'api', dependencies: [] },
  { name: 'manual', dependencies: [] },
];
const DEFAULT = PROJECTS.map((project) => project.name).filter((name) => name !== 'manual');

/** The files of a project under `root`, POSIX or Windows. */
function fakeFiles(root: string, paths: path.PlatformPath): { exists: (file: string) => boolean; realpath: (file: string) => string } {
  const files = ['tests', 'tests/app', 'tests/app/login.spec.ts', 'tests/app/cart.spec.ts', 'tests/webhooks/hooks.spec.ts', 'lists/regression.txt'].map((file) =>
    paths.join(root, ...file.split('/')),
  );
  // A case-insensitive file system on Windows: any case exists, realpath gives the real one.
  const find = (file: string): string | undefined => files.find((known) => (paths === path.win32 ? known.toLowerCase() === file.toLowerCase() : known === file));
  return { exists: (file) => find(paths.resolve(file)) !== undefined || paths.resolve(file) === paths.resolve(root), realpath: (file) => find(paths.resolve(file)) ?? file };
}

const POSIX_ROOT = '/home/ana/work/shop';
const WIN_ROOT = 'C:\\Users\\ana\\work\\shop';
/** As Loupe's mask: any home folder (`GENERIC_HOMES`), and a `redact.env` value. */
const mask = (text: string): string => text.replace(/\/home\/[^/]+/g, '~').replace(/C:\\Users\\[^\\]+/gi, '~').replaceAll('s3cr3t', '[REDACTED]');

function resolver(flavor: 'posix' | 'win32' = 'posix', cwd?: string): FileResolver {
  const paths = flavor === 'win32' ? path.win32 : path.posix;
  const root = flavor === 'win32' ? WIN_ROOT : POSIX_ROOT;
  return filterResolver({ cwd: cwd ?? root, configDir: root, mask, paths, ...fakeFiles(root, paths) });
}

interface Options extends Partial<Omit<SelectionInput, 'command'>> {
  version?: string;
  flavor?: 'posix' | 'win32';
}

function select(args: string[] | null, options: Options = {}): Selection {
  const { version, flavor, ...overrides } = options;
  return sealSelection(
    readSelection({
      command: args === null ? null : parseTestCommand([...BIN, 'test', ...args], version),
      merged: false,
      projects: PROJECTS,
      filteredProjects: undefined,
      nonDefaultProjects: ['manual'],
      runProjects: DEFAULT,
      configGrep: [],
      configGrepInvert: [],
      configFile: flavor === 'win32' ? `${WIN_ROOT}\\playwright.config.ts` : `${POSIX_ROOT}/playwright.config.ts`,
      repeatEach: 1,
      shard: null,
      only: false,
      scopeOverride: null,
      truncation: [],
      script: null,
      resolveFile: resolver(flavor),
      ...overrides,
    }),
    mask,
  );
}

const id = (args: string[] | null, options: Options = {}): string | null => select(args, options).id;

describe('the empty selection', () => {
  it('is the selection of a plain run: every default project, no filter', () => {
    const selection = select([]);
    expect(selection).toMatchObject({ source: 'command', projects: null, noDeps: false, grep: [], grepInvert: [], files: [], testList: null, repeatEach: null, shard: null, config: 'playwright.config.ts', notComparable: [] });
    expect(selection.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('is the same on POSIX and Windows, from any folder, on any machine', () => {
    const plain = id([]);
    expect(id([], { flavor: 'win32' })).toBe(plain);
    expect(id([], { resolveFile: resolver('posix', `${POSIX_ROOT}/tests`) })).toBe(plain);
    expect(id([], { configFile: '/srv/ci/build/42/playwright.config.ts', resolveFile: () => null })).toBe(plain);
  });

  it('is what options that select nothing leave', () => {
    expect(id(['--workers', '4', '--headed', '--reporter', 'list', '--retries=2', '--trace', 'on', '-x'])).toBe(id([]));
  });

  it('has a fixed form: changing it needs a new SELECTION_VERSION', () => {
    expect(id([])).toBe('b488dd366912cf7c');
    expect(id(['--project', 'app', 'webhooks', '--grep', '@regression'])).toBe('f1e66cc1c2f05052');
  });
});

describe('projects', () => {
  it('does not depend on the order or the form of --project', () => {
    const expected = id(['--project', 'app', '--project', 'webhooks']);
    for (const args of [
      ['--project', 'webhooks', '--project', 'app'],
      ['--project', 'webhooks', 'app'],
      ['--project=app', '--project=webhooks'],
      ['--project', 'APP', '--project', 'Webhooks'],
      ['--project', 'app', '--project', 'webhooks', '--project', 'app'],
    ]) {
      expect(id(args), args.join(' ')).toBe(expected);
    }
    expect(select(['--project', 'webhooks', 'app']).projects).toEqual(['app', 'webhooks']);
  });

  it('matches wildcards as Playwright does', () => {
    expect(matchProjects(['app*'], DEFAULT)).toEqual(['app', 'app-mobile']);
    expect(matchProjects(['*HOOK*'], DEFAULT)).toEqual(['webhooks']);
    expect(matchProjects(['a.p'], ['app', 'a.p'])).toEqual(['a.p']);
    expect(id(['--project', 'app*'])).toBe(id(['--project', 'app', '--project', 'app-mobile']));
  });

  it('reads the projects Playwright resolved when it gives them (1.64+), with the same result', () => {
    expect(id(['--project', 'app*'], { filteredProjects: ['app', 'app-mobile'] })).toBe(id(['--project', 'app*']));
    // merge-reports and older versions: none given.
    expect(id(['--project', 'app'], { filteredProjects: [] })).toBe(id(['--project', 'app']));
  });

  it('leaves out a project another requested one runs as a dependency or teardown', () => {
    expect(id(['--project', 'setup', '--project', 'app'])).toBe(id(['--project', 'app']));
    expect(id(['--project', 'cleanup', '--project', 'app'])).toBe(id(['--project', 'app']));
    expect(select(['--project', 'setup', 'cleanup', 'app']).projects).toEqual(['app']);
  });

  it('is every default project when the requested ones and their dependencies cover them', () => {
    expect(select(['--project', 'app', 'app-mobile', 'webhooks', 'api']).projects).toBeNull();
    expect(id(['--project', '*'])).toBe(id([]));
    // A project with default: false counts only when requested.
    expect(select(['--project', 'manual']).projects).toEqual(['manual']);
    expect(select(['--project', '*']).projects).toBeNull();
  });

  it('takes every project as a default one when the flags are unknown', () => {
    expect(select(['--project', 'app', 'app-mobile', 'webhooks', 'api'], { nonDefaultProjects: undefined }).projects).toEqual(['api', 'app', 'app-mobile', 'webhooks']);
  });

  it('records --no-deps only when it changes what runs', () => {
    expect(select(['--project', 'app', '--no-deps'])).toMatchObject({ projects: ['app'], noDeps: true });
    expect(id(['--project', 'app', '--no-deps'])).not.toBe(id(['--project', 'app']));
    expect(id(['--project', 'webhooks', '--no-deps'])).toBe(id(['--project', 'webhooks']));
    // Under --no-deps, a requested dependency runs as a requested project.
    expect(select(['--project', 'setup', 'app', '--no-deps']).projects).toEqual(['app', 'setup']);
  });
});

describe('grep', () => {
  it('compiles a command-line pattern as Playwright does', () => {
    expect(cliPattern('@regression')).toEqual({ source: '@regression', flags: 'gi', from: 'cli' });
    expect(cliPattern('/@regression/i')).toEqual({ source: '@regression', flags: 'i', from: 'cli' });
    expect(cliPattern('/@regression/gi')).toEqual(cliPattern('@regression'));
    // The same regular expression, written two ways.
    expect(cliPattern('a/b')).toEqual(cliPattern('a\\/b'));
    // Invalid: Playwright stops before any test.
    expect(cliPattern('(')).toEqual({ source: '(', flags: 'gi', from: 'cli' });
  });

  it('does not depend on how the option is written, nor where', () => {
    const expected = id(['--grep', '@regression', '--grep-invert', '@flaky']);
    for (const args of [
      ['-g', '@regression', '-G', '@flaky'],
      ['--grep=@regression', '--grep-invert=@flaky'],
      ['-g@regression', '-G@flaky'],
      ['--grep-invert', '@flaky', '--grep', '@regression'],
      ['--grep', '/@regression/gi', '--grep-invert', '@flaky'],
      // As commander: the last value wins.
      ['--grep', '@smoke', '--grep', '@regression', '--grep-invert', '@flaky'],
    ]) {
      expect(id(args), args.join(' ')).toBe(expected);
    }
    expect(id(['--grep', '/@regression/i'])).not.toBe(id(['--grep', '@regression']));
  });

  it('reads -gv by version, so the same selection on 1.52 and 1.66 has one id', () => {
    expect(id(['-gv', '@flaky'], { version: '1.52.0' })).toBe(id(['-G', '@flaky'], { version: '1.66.0' }));
    expect(id(['-gv', '@flaky'], { version: '1.66.0' })).toBe(id(['-g', 'v', '@flaky'], { version: '1.66.0' }));
  });

  it('keeps the config grep apart from the command line one', () => {
    const fromConfig = configPatterns([/@regression/, /@smoke/], /@flaky/);
    const selection = select([], { configGrep: fromConfig.grep, configGrepInvert: fromConfig.grepInvert });
    expect(selection.grep).toEqual([
      { source: '@regression', flags: '', from: 'config' },
      { source: '@smoke', flags: '', from: 'config' },
    ]);
    expect(selection.grepInvert).toEqual([{ source: '@flaky', flags: '', from: 'config' }]);
    expect(id([], { configGrep: [/@regression/gi] })).not.toBe(id(['--grep', '@regression']));
    // The order of a config array does not matter.
    expect(id([], { configGrep: [/@smoke/, /@regression/] })).toBe(id([], { configGrep: fromConfig.grep }));
  });

  it('leaves the default config grep out', () => {
    expect(configPatterns(/.*/, null)).toEqual({ grep: [], grepInvert: [] });
  });
});

describe('file filters', () => {
  it('turns a filter naming an existing path into a path relative to the config folder', () => {
    const expected = select(['tests/app/login.spec.ts']).files;
    expect(expected).toEqual(['tests/app/login.spec.ts']);
    for (const filter of ['./tests/app/login.spec.ts', `${POSIX_ROOT}/tests/app/login.spec.ts`, 'tests//app/login.spec.ts']) {
      expect(select([filter]).files, filter).toEqual(expected);
    }
    expect(select(['login.spec.ts'], { resolveFile: resolver('posix', `${POSIX_ROOT}/tests/app`) }).files).toEqual(expected);
  });

  it('gives the same filter on Windows, written with / (Playwright never reads \\ as a separator)', () => {
    for (const filter of ['tests/app/login.spec.ts', './tests/app/login.spec.ts', 'C:/Users/ana/work/shop/tests/app/login.spec.ts', 'Tests/App/Login.spec.ts']) {
      expect(select([filter], { flavor: 'win32' }).files, filter).toEqual(['tests/app/login.spec.ts']);
    }
    expect(id(['tests/app/login.spec.ts:12'], { flavor: 'win32' })).toBe(id(['tests/app/login.spec.ts:12']));
  });

  it('keeps a filter holding \\ as written, on every OS', () => {
    expect(select(['tests\\app\\login.spec.ts'], { flavor: 'win32' }).files).toEqual(['tests\\app\\login.spec.ts']);
    expect(id(['tests\\app\\login.spec.ts'], { flavor: 'win32' })).toBe(id(['tests\\app\\login.spec.ts']));
    expect(select(['login\\.spec']).files).toEqual(['login\\.spec']);
  });

  it('keeps the line and column, and the trailing /', () => {
    expect(normaliseFilter('./tests/app/login.spec.ts:12:5', resolver())).toBe('tests/app/login.spec.ts:12:5');
    expect(normaliseFilter('./tests/app/', resolver())).toBe('tests/app/');
    expect(normaliseFilter('./tests/app', resolver())).toBe('tests/app');
    expect(normaliseFilter('.', resolver())).toBe('.');
  });

  it('keeps any other filter as written: a regular expression for Playwright', () => {
    expect(select(['login', '/cart/i', 'missing.spec.ts']).files).toEqual(['/cart/i', 'login', 'missing.spec.ts']);
  });

  it('sorts the filters and keeps each once, so their order does not matter', () => {
    expect(id(['tests/webhooks/hooks.spec.ts', 'tests/app/login.spec.ts'])).toBe(id(['./tests/app/login.spec.ts', 'tests/webhooks/hooks.spec.ts', 'tests/app/login.spec.ts']));
  });

  it('never keeps an absolute path or a home folder', () => {
    // Outside the config folder, from a folder above the home: the bare name.
    const outside = filterResolver({ cwd: '/', configDir: POSIX_ROOT, mask, paths: path.posix, exists: () => true, realpath: (file) => file });
    expect(normaliseFilter('/home/bob/x.spec.ts', outside)).toBe('x.spec.ts');
    // Inside the home: relative, nothing to reveal.
    expect(normaliseFilter('/home/ana/work/common/x.spec.ts', outside)).toBe('../common/x.spec.ts');
    // Another drive: no relative form.
    const drives = filterResolver({ cwd: 'D:\\', configDir: WIN_ROOT, mask, paths: path.win32, exists: () => true, realpath: (file) => file });
    expect(normaliseFilter('D:/shared/x.spec.ts', drives)).toBe('x.spec.ts');
    // A filter naming nothing that exists, under the home: masked.
    expect(select(['/home/ana/gone/x.spec.ts']).files).toEqual(['~/gone/x.spec.ts']);
    expect(JSON.stringify(select(['/home/ana/gone/x.spec.ts']))).not.toContain('/home/ana');
  });

  it('reads test lists as paths', () => {
    expect(select(['--test-list', `${POSIX_ROOT}/lists/regression.txt`])).toMatchObject({ testList: 'lists/regression.txt', testListInvert: null });
    expect(id(['--test-list', './lists/regression.txt'])).not.toBe(id(['--test-list-invert', './lists/regression.txt']));
    expect(id(['--test-list', 'lists/regression.txt'], { flavor: 'win32' })).toBe(id(['--test-list', 'lists/regression.txt']));
  });
});

describe('the rest of the selection', () => {
  it('counts --browser: another browser tests another surface', () => {
    expect(select(['--browser', 'webkit']).browser).toBe('webkit');
    expect(id(['--browser', 'webkit'])).not.toBe(id(['--browser', 'firefox']));
    expect(id(['--browser=webkit', '--browser', 'firefox'])).toBe(id(['--browser', 'firefox']));
    expect(select(['--browser', 'webkit'], { scopeOverride: 'full' }).browser).toBeNull();
  });

  it('counts repeatEach above 1, the shard of a run written by one shard, and the config name', () => {
    expect(select([], { repeatEach: 3 }).repeatEach).toBe(3);
    expect(id([], { repeatEach: 3 })).not.toBe(id([]));
    expect(id([], { shard: { current: 1, total: 3 } })).not.toBe(id([], { shard: { current: 2, total: 3 } }));
    expect(id([], { configFile: '/x/playwright.smoke.config.ts' })).not.toBe(id([]));
    expect(select([], { configFile: 'C:\\x\\e2e.config.ts' }).config).toBe('e2e.config.ts');
    expect(select([], { configFile: undefined }).config).toBeNull();
  });

  it('gives a merged run the projects of its blobs, compared only with merged runs', () => {
    const merged = select(null, { merged: true, runProjects: ['webhooks', 'setup', 'app', 'setup'] });
    expect(merged).toMatchObject({ source: 'merge', projects: ['app', 'setup', 'webhooks'], config: null, grep: [], notComparable: [] });
    expect(merged.id).not.toBe(id(['--project', 'app', 'webhooks']));
    expect(merged.id).not.toBeNull();
  });

  it('is unknown when there is no command line to read', () => {
    expect(select(null)).toMatchObject({ id: null, source: 'unknown', projects: null, notComparable: ['unknown'] });
  });
});

describe('runs never compared', () => {
  it('when the selection depends on the moment', () => {
    expect(select(['--last-failed']).notComparable).toEqual(['last-failed']);
    expect(select(['--only-changed', 'main']).notComparable).toEqual(['only-changed']);
    expect(select([], { only: true }).notComparable).toEqual(['only']);
    expect(select(['--some-future-option', 'x']).notComparable).toEqual(['unknown-option']);
    // Their selection is read as for any run.
    expect(select(['--last-failed', '--project', 'app']).projects).toEqual(['app']);
  });

  it('when the run did not run its whole selection', () => {
    expect(truncationReasons({ status: 'interrupted', maxFailures: 0, failed: 0, notRun: 4 })).toEqual(['interrupted']);
    expect(truncationReasons({ status: 'timedout', maxFailures: 0, failed: 0, notRun: 4 })).toEqual(['timed-out']);
    expect(truncationReasons({ status: 'failed', maxFailures: 1, failed: 1, notRun: 9 })).toEqual(['max-failures']);
    // --max-failures that stopped nothing.
    expect(truncationReasons({ status: 'failed', maxFailures: 5, failed: 2, notRun: 0 })).toEqual([]);
    expect(truncationReasons({ status: 'failed', maxFailures: 2, failed: 2, notRun: 0 })).toEqual([]);
    // A failed setup project leaves tests without an attempt: still comparable.
    expect(truncationReasons({ status: 'failed', maxFailures: 0, failed: 1, notRun: 12 })).toEqual([]);
    expect(select([], { truncation: ['interrupted'] }).notComparable).toEqual(['interrupted']);
  });

  it('with LOUPE_RUN_SCOPE=partial', () => {
    expect(select(['--project', 'app'], { scopeOverride: 'partial' }).notComparable).toEqual(['env']);
  });

  it('lists every reason in a fixed order', () => {
    expect(select(['--only-changed', '--last-failed', '--future'], { only: true, scopeOverride: 'partial', truncation: ['interrupted'] }).notComparable).toEqual([
      'env',
      'last-failed',
      'only-changed',
      'only',
      'unknown-option',
      'interrupted',
    ]);
  });
});

describe('LOUPE_RUN_SCOPE=full', () => {
  it('gives the selection of a plain run of the same config', () => {
    const forced = select(['--project', 'app', '--grep', '@x', '--last-failed', 'login', '--future'], { scopeOverride: 'full', only: true, shard: { current: 1, total: 2 } });
    expect(forced.id).toBe(id([]));
    expect(forced).toMatchObject({ projects: null, grep: [], files: [], shard: null, unknownOptions: [], notComparable: [] });
    // The config's own grep and a truncation stay.
    expect(select(['--grep', '@x'], { scopeOverride: 'full', configGrep: [/@regression/] }).id).toBe(id([], { configGrep: [/@regression/] }));
    expect(select([], { scopeOverride: 'full', truncation: ['timed-out'] }).notComparable).toEqual(['timed-out']);
  });
});

describe('sealing', () => {
  it('masks every text before computing the id, so the id holds no secret', () => {
    const selection = select(['--grep', 'token=s3cr3t', '/home/ana/gone/s3cr3t.spec.ts', '--future-s3cr3t'], { script: 'run-s3cr3t' });
    expect(JSON.stringify(selection)).not.toContain('s3cr3t');
    expect(selection.grep[0]?.source).toBe('token=[REDACTED]');
    expect(selection.script).toBe('run-[REDACTED]');
    expect(selection.unknownOptions).toEqual(['--future-[REDACTED]']);
    // Two secrets masked the same way give one id: the id is computed on what is recorded.
    expect(id(['--grep', 'token=s3cr3t'])).toBe(id(['--grep', 'token=[REDACTED]']));
  });

  it('sorts after masking, so the order never depends on a secret', () => {
    expect(select(['--project', 'manual', 'webhooks']).projects).toEqual(['manual', 'webhooks']);
    expect(select(['zz', 'aa-s3cr3t']).files).toEqual(['aa-[REDACTED]', 'zz']);
  });

  it('cuts the script label after masking, and leaves it out of the id', () => {
    const long = select([], { script: `s3cr3t-${'x'.repeat(200)}` }).script ?? '';
    expect(long.startsWith('[REDACTED]-')).toBe(true);
    expect(long).toHaveLength(MAX_SCRIPT);
    expect(long.endsWith('…')).toBe(true);
    expect(id([], { script: 'regression' })).toBe(id([]));
  });
});

describe('the recorded form', () => {
  const required = ((schema['$defs'] as Record<string, Record<string, unknown>>)['Selection']?.['required'] ?? []) as string[];

  it('lists its keys in the order of the schema, whatever the selection', () => {
    expect(required.length).toBeGreaterThan(0);
    expect(Object.keys(select([]))).toEqual(required);
    expect(Object.keys(select(['--project', 'app', '--shard', '1/2', '--repeat-each', '2']))).toEqual(required);
    expect(Object.keys(select(null))).toEqual(required);
    expect(Object.keys(unknownSelection())).toEqual(required);
  });

  it('gives a selection Loupe could not read no id, and never compares it', () => {
    expect(unknownSelection()).toMatchObject({ id: null, source: 'unknown', notComparable: ['unknown'] });
  });
});

describe('the warnings of a selection', () => {
  it('names the unknown options once, and says when a selection could not be read, except for an IDE run', () => {
    expect(selectionWarnings(select([]), { ide: false })).toEqual([]);
    expect(selectionWarnings(select(['--future', '--other']), { ide: false })).toEqual([unknownOptionsWarning(['--future', '--other'])]);
    expect(selectionWarnings(unknownSelection(), { ide: false })).toEqual([UNREADABLE_SELECTION_WARNING]);
    expect(selectionWarnings(unknownSelection(), { ide: true })).toEqual([]);
  });
});

describe('the script label', () => {
  it('is the npm script, never npx', () => {
    expect(scriptLabel({ npm_lifecycle_event: 'test:regression' })).toBe('test:regression');
    expect(scriptLabel({ npm_lifecycle_event: 'npx' })).toBeNull();
    expect(scriptLabel({ npm_lifecycle_event: ' ' })).toBeNull();
    expect(scriptLabel({})).toBeNull();
  });
});

describe('the unknown options warning', () => {
  it('names the options, never a value', () => {
    expect(unknownOptionsWarning(['--future'])).toBe(
      'Loupe: playwright test option unknown to this version of Loupe: --future. The run is partial and not compared with earlier runs; a newer Loupe may know it.',
    );
    expect(unknownOptionsWarning(['--a', '--b'])).toContain('options unknown to this version of Loupe: --a, --b.');
  });
});

/**
 * The contract of the option roles (src/core/scope.ts): every `select` option
 * changes the selection, every `state` option makes the run never compared.
 * A new option with either role needs an example here.
 */
describe('the option roles', () => {
  const selecting: Record<string, () => [string | null, string | null]> = {
    '-c': () => [id([]), id(['-c', 'other.config.ts'], { configFile: '/x/other.config.ts' })],
    '--config': () => [id([]), id(['--config', 'other.config.ts'], { configFile: '/x/other.config.ts' })],
    '-g': () => [id([]), id(['-g', '@x'])],
    '--grep': () => [id([]), id(['--grep', '@x'])],
    '-G': () => [id([]), id(['-G', '@x'])],
    '-gv': () => [id([], { version: '1.52.0' }), id(['-gv', '@x'], { version: '1.52.0' })],
    '--grep-invert': () => [id([]), id(['--grep-invert', '@x'])],
    '--browser': () => [id([]), id(['--browser', 'webkit'])],
    '--no-deps': () => [id(['--project', 'app']), id(['--project', 'app', '--no-deps'])],
    '--project': () => [id([]), id(['--project', 'app'])],
    '--repeat-each': () => [id([]), id(['--repeat-each', '2'], { repeatEach: 2 })],
    '--shard': () => [id([]), id(['--shard', '1/2'], { shard: { current: 1, total: 2 } })],
    '--test-list': () => [id([]), id(['--test-list', 'lists/regression.txt'])],
    '--test-list-invert': () => [id([]), id(['--test-list-invert', 'lists/regression.txt'])],
  };
  const state: Record<string, string[]> = {
    '--last-failed': ['--last-failed'],
    '--only-changed': ['--only-changed'],
  };

  it.each(knownOptions().filter((name) => optionRole(name) === 'select'))('%s changes the selection', (name) => {
    const example = selecting[name];
    expect(example, `add an example for ${name}`).toBeDefined();
    const [before, after] = (example as () => [string | null, string | null])();
    expect(after).not.toBe(before);
  });

  it.each(knownOptions().filter((name) => optionRole(name) === 'state'))('%s makes the run never compared', (name) => {
    const args = state[name];
    expect(args, `add an example for ${name}`).toBeDefined();
    expect(select(args as string[]).notComparable.length).toBeGreaterThan(0);
  });
});
