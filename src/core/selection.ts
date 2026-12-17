import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { RunScope, Selection, SelectionPattern, SelectionSource } from '../schema/v2.js';
import { cutText } from './history/cut.js';
import { shownPath } from './paths.js';
import { type ProjectRef, type TestCommand, withDependencies } from './scope.js';

/**
 * The selection of a run: what chose its tests, normalised so the same
 * command gives the same selection on every machine and OS, whatever the
 * order of its options. Two runs are compared at run level only when they
 * have the same selection id (brief 29).
 *
 * Read from the command line (Loupe's parser, `src/core/scope.ts`) and the
 * resolved config only: no internal of Playwright. Pure apart from
 * `filterResolver`, which looks at the file system.
 *
 * What is in, and why:
 *
 * - `projects`: the projects requested with `--project`, as the config names
 *   them (matched as Playwright does: case-insensitive, `*` wildcards), minus
 *   those another requested project already pulls in as a dependency or
 *   teardown (Playwright runs them as dependencies, so `--project setup
 *   --project app` is `--project app`). Null without `--project`, or when the
 *   requested projects and their dependencies cover every default project.
 * - `noDeps`: `--no-deps`, when a requested project has a dependency or teardown.
 * - `grep` / `grepInvert`: the command line's (the last one given, compiled as
 *   Playwright does: `@x` is `/@x/gi`, `/@x/i` is `/@x/i`) and the config's
 *   top-level ones. A project's own `grep` is not in: it defines the project,
 *   like `testMatch`.
 * - `files`: the file filters. A filter naming an existing path becomes that
 *   path relative to the config folder, with `/`; any other filter, and any
 *   filter holding `\` (Playwright reads it as a regular expression, where `\`
 *   escapes, and never as a separator), stays as written.
 * - `testList` / `testListInvert`: the `--test-list` files, as paths.
 * - `browser`: `--browser`, which runs every project in another browser.
 * - `repeatEach` when not 1, the shard of a run written by one shard, the config file's name.
 *
 * A run written by `merge-reports` sees only the projects of its blobs:
 * source `merge`, compared only with merged runs.
 */

export const SELECTION_VERSION = 1;

export type { Selection, SelectionPattern, SelectionSource };

/** Why a run is never compared at run level, whatever its selection; in this order. */
export const NOT_COMPARABLE_REASONS = [
  'env',
  'last-failed',
  'only-changed',
  'only',
  'unknown-option',
  'interrupted',
  'timed-out',
  'max-failures',
  'unknown',
] as const;
export type NotComparableReason = (typeof NOT_COMPARABLE_REASONS)[number];

/** A file filter (its file part) as a path relative to the config folder, with `/`; null when it names no existing path. */
export type FileResolver = (file: string) => string | null;

export interface SelectionInput {
  /** The parsed `playwright test` command line; null when it is not one (`merge-reports`, the IDE's test server). */
  command: TestCommand | null;
  /** Written by `merge-reports`. */
  merged: boolean;
  /** Every project of the config. */
  projects: readonly ProjectRef[];
  /** `config.filteredProjects` (Playwright 1.64+); empty or undefined when unavailable. */
  filteredProjects: readonly string[] | undefined;
  /** Projects with `default: false`; undefined when unknown. */
  nonDefaultProjects: readonly string[] | undefined;
  /** Projects that have a suite in this run. */
  runProjects: readonly string[];
  /** The config's top-level `grep` / `grepInvert`, without the default (`configPatterns`). */
  configGrep: readonly RegExp[];
  configGrepInvert: readonly RegExp[];
  /** `config.configFile`. */
  configFile: string | undefined;
  /** The largest `repeatEach` of the projects that ran. */
  repeatEach: number;
  shard: { current: number; total: number } | null;
  /** A `test.only` / `describe.only` is in effect. */
  only: boolean;
  /** `LOUPE_RUN_SCOPE`. */
  scopeOverride: RunScope | null;
  /** `truncationReasons()`. */
  truncation: readonly NotComparableReason[];
  /** `scriptLabel()`. */
  script: string | null;
  resolveFile: FileResolver;
}

/** Longest script label kept, after masking. */
export const MAX_SCRIPT = 100;

/** Playwright's default `grep`, which selects everything. */
export function isDefaultGrep(grep: RegExp | readonly RegExp[]): boolean {
  return grep instanceof RegExp && grep.source === '.*' && grep.flags === '';
}

/** The config's top-level `grep` and `grepInvert` as lists, the default left out. */
export function configPatterns(
  grep: RegExp | readonly RegExp[],
  grepInvert: RegExp | readonly RegExp[] | null,
): { grep: RegExp[]; grepInvert: RegExp[] } {
  const list = (value: RegExp | readonly RegExp[] | null): RegExp[] => (value === null ? [] : value instanceof RegExp ? [value] : [...value]);
  return { grep: isDefaultGrep(grep) ? [] : list(grep), grepInvert: list(grepInvert) };
}

/** The npm script that started the run; null outside one, and under `npx` / `npm exec`, which set it to `npx`. */
export function scriptLabel(env: Readonly<Record<string, string | undefined>>): string | null {
  const event = env['npm_lifecycle_event']?.trim() ?? '';
  return event === '' || event === 'npx' ? null : event;
}

/**
 * Why a run that did not run its whole selection is never compared: stopped
 * (Ctrl+C, a signal), past `globalTimeout`, or stopped by `--max-failures`.
 * The last only when it stopped the run: enough failures, and tests left
 * without an attempt. A run whose setup project failed has tests without an
 * attempt too, but no `maxFailures` reached: it stays comparable.
 */
export function truncationReasons(run: { status: string; maxFailures: number; failed: number; notRun: number }): NotComparableReason[] {
  const reasons: NotComparableReason[] = [];
  if (run.status === 'interrupted') reasons.push('interrupted');
  if (run.status === 'timedout') reasons.push('timed-out');
  if (run.maxFailures > 0 && run.failed >= run.maxFailures && run.notRun > 0) reasons.push('max-failures');
  return reasons;
}

/** The one stderr line for options Loupe does not know: their names (masked by the caller), never their values. */
export function unknownOptionsWarning(names: readonly string[]): string {
  const options = names.length > 1 ? 'options' : 'option';
  return `Loupe: playwright test ${options} unknown to this version of Loupe: ${names.join(', ')}. The run is partial and not compared with earlier runs; a newer Loupe may know ${names.length > 1 ? 'them' : 'it'}.`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The config's projects that `--project` patterns select, in config order, as Playwright matches them. */
export function matchProjects(patterns: readonly string[], names: readonly string[]): string[] {
  const exact = new Set<string>();
  const wildcards: RegExp[] = [];
  for (const pattern of patterns) {
    const lower = pattern.toLocaleLowerCase();
    if (lower.includes('*')) wildcards.push(new RegExp(`^${lower.split('*').map(escapeRegExp).join('.*')}$`, 'i'));
    else exact.add(lower);
  }
  return names.filter((name) => {
    const lower = name.toLocaleLowerCase();
    return exact.has(lower) || wildcards.some((wildcard) => wildcard.test(lower));
  });
}

/** Every project the `requested` ones pull in as dependencies or teardowns, transitively. */
function dependencyNames(requested: readonly string[], projects: readonly ProjectRef[]): Set<string> {
  const byName = new Map(projects.map((project) => [project.name, project]));
  const pending: string[] = [];
  const pull = (name: string): void => {
    const project = byName.get(name);
    if (!project) return;
    pending.push(...project.dependencies);
    if (project.teardown) pending.push(project.teardown);
  };
  requested.forEach(pull);
  const result = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop() as string;
    if (result.has(name)) continue;
    result.add(name);
    pull(name);
  }
  return result;
}

function selectedProjects(command: TestCommand, input: SelectionInput): { projects: string[] | null; noDeps: boolean } {
  const names = input.projects.map((project) => project.name);
  const nonDefault = new Set(input.nonDefaultProjects ?? []);
  const patterns = command.values.get('--project') ?? [];
  const filtered = input.filteredProjects && input.filteredProjects.length > 0 ? input.filteredProjects : undefined;
  const requested = patterns.length === 0 ? names.filter((name) => !nonDefault.has(name)) : [...(filtered ?? matchProjects(patterns, names))];
  const byName = new Map(input.projects.map((project) => [project.name, project]));
  const noDeps =
    command.options.has('--no-deps') &&
    requested.some((name) => {
      const project = byName.get(name);
      return project !== undefined && (project.dependencies.length > 0 || Boolean(project.teardown));
    });
  if (patterns.length === 0) return { projects: null, noDeps };
  const running = noDeps ? new Set(requested) : withDependencies(requested, input.projects);
  if (names.every((name) => nonDefault.has(name) || running.has(name))) return { projects: null, noDeps };
  const dependencies = noDeps ? new Set<string>() : dependencyNames(requested, input.projects);
  return { projects: requested.filter((name) => !dependencies.has(name)), noDeps };
}

const REGEX_LITERAL = /^\/(.*)\/([gi]*)$/;
/** Playwright's `file:line:column`. */
const LOCATION = /^(.*?):(\d+):?(\d+)?$/;

/** A `--grep` / `--grep-invert` value as Playwright compiles it (`forceRegExp`). */
export function cliPattern(value: string): SelectionPattern {
  const literal = REGEX_LITERAL.exec(value);
  const [source, flags] = literal ? [literal[1] as string, literal[2] as string] : [value, 'gi'];
  try {
    const compiled = new RegExp(source, flags);
    return { source: compiled.source, flags: compiled.flags, from: 'cli' };
  } catch {
    // Playwright stops on an invalid pattern before any test runs: this run is not recorded.
    return { source, flags, from: 'cli' };
  }
}

function configPattern(pattern: RegExp): SelectionPattern {
  return { source: pattern.source, flags: pattern.flags, from: 'config' };
}

/** A file filter: an existing path relative to the config folder, with its `:line:column`; otherwise as written. */
export function normaliseFilter(filter: string, resolve: FileResolver): string {
  const location = LOCATION.exec(filter);
  const file = location ? (location[1] as string) : filter;
  if (file === '' || file.includes('\\') || REGEX_LITERAL.test(file)) return filter;
  const resolved = resolve(file);
  if (resolved === null) return filter;
  // `tests/app/` does not match `tests/app-mobile/`, `tests/app` does: the trailing `/` stays.
  const slash = file.endsWith('/') && resolved !== '.' ? '/' : '';
  return `${resolved}${slash}${filter.slice(file.length)}`;
}

/**
 * Resolves file filters against the file system: relative to `cwd` (as typed), then relative to the config
 * folder, with the real case of each name (a case-insensitive file system accepts any). A path that has no
 * relative form to show, or would reveal a home from above it, becomes its bare name (`shownPath`).
 */
export function filterResolver(options: {
  cwd: string;
  configDir: string;
  mask: (text: string) => string;
  paths?: path.PlatformPath;
  exists?: (file: string) => boolean;
  realpath?: (file: string) => string;
}): FileResolver {
  const paths = options.paths ?? path;
  const exists = options.exists ?? existsSync;
  const realpath = options.realpath ?? realpathSync.native;
  const real = (file: string): string => {
    try {
      return realpath(file);
    } catch {
      return file;
    }
  };
  const base = real(paths.resolve(options.configDir));
  return (file) => {
    const absolute = paths.resolve(options.cwd, file);
    let found = false;
    try {
      found = exists(absolute);
    } catch {
      found = false;
    }
    if (!found) return null;
    const target = real(absolute);
    return paths.relative(base, target) === '' ? '.' : shownPath(target, base, options.mask, paths);
  };
}

function last(values: readonly string[] | undefined): string | null {
  return values && values.length > 0 ? (values[values.length - 1] as string) : null;
}

function ordered(reasons: ReadonlySet<NotComparableReason>): NotComparableReason[] {
  return NOT_COMPARABLE_REASONS.filter((reason) => reasons.has(reason));
}

function baseName(file: string | undefined): string | null {
  if (!file) return null;
  return file.split(/[\\/]/).pop() || null;
}

const NOTHING = {
  id: null,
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
  config: null,
  unknownOptions: [],
  script: null,
} satisfies Omit<Selection, 'source' | 'notComparable'>;

/** The selection of a run Loupe could not read: never compared at run level. */
export function unknownSelection(): Selection {
  return sealSelection({ ...NOTHING, source: 'unknown', notComparable: ['unknown'] }, (text) => text);
}

/** The line for a selection that could not be read from a `playwright test` command line. */
export const UNREADABLE_SELECTION_WARNING =
  'Loupe: the test selection of this run could not be read; the run is not compared with earlier runs.';

/**
 * The warnings a sealed selection calls for, one line each: options Loupe does not know (their names, never
 * their values), and a selection it could not read, except for an IDE run (the VS Code extension's test server
 * has no command line to read, and an IDE run is never compared anyway).
 */
export function selectionWarnings(selection: Selection, origin: { ide: boolean }): string[] {
  const warnings: string[] = [];
  if (selection.unknownOptions.length > 0) warnings.push(unknownOptionsWarning(selection.unknownOptions));
  if (selection.source === 'unknown' && !origin.ide) warnings.push(UNREADABLE_SELECTION_WARNING);
  return warnings;
}

/**
 * The selection of a run, not masked yet and without its id (`sealSelection`).
 *
 * `LOUPE_RUN_SCOPE=full` gives the selection of a plain `playwright test` of
 * the same config: what the command selected (projects, its grep, file
 * filters, test lists, browser, shard) and the reasons that come from it are left
 * out; the config's grep, `repeatEach`, the config name and a truncation stay.
 * `LOUPE_RUN_SCOPE=partial` adds `env`.
 */
export function readSelection(input: SelectionInput): Selection {
  const reasons = new Set<NotComparableReason>(input.truncation);
  const forcedFull = input.scopeOverride === 'full';
  if (input.scopeOverride === 'partial') reasons.add('env');
  if (input.only && !forcedFull) reasons.add('only');
  if (input.merged) {
    return { ...NOTHING, source: 'merge', projects: forcedFull ? null : [...new Set(input.runProjects)], notComparable: ordered(reasons) };
  }
  const { command } = input;
  if (!command) {
    reasons.add('unknown');
    return { ...NOTHING, source: 'unknown', notComparable: ordered(reasons) };
  }
  const fromConfig = {
    grep: input.configGrep.map(configPattern),
    grepInvert: input.configGrepInvert.map(configPattern),
    repeatEach: input.repeatEach > 1 ? input.repeatEach : null,
    config: baseName(input.configFile),
    script: input.script,
  };
  if (forcedFull) return { ...NOTHING, ...fromConfig, source: 'command', notComparable: ordered(reasons) };

  if (command.options.has('--last-failed')) reasons.add('last-failed');
  if (command.options.has('--only-changed')) reasons.add('only-changed');
  if (command.unknown.length > 0) reasons.add('unknown-option');
  const cli = (name: string): SelectionPattern[] => {
    const value = last(command.values.get(name));
    return value === null ? [] : [cliPattern(value)];
  };
  const list = (name: string): string | null => {
    const value = last(command.values.get(name));
    return value === null ? null : (input.resolveFile(value) ?? value);
  };
  return {
    ...NOTHING,
    ...fromConfig,
    source: 'command',
    ...selectedProjects(command, input),
    grep: [...cli('--grep'), ...fromConfig.grep],
    grepInvert: [...cli('--grep-invert'), ...fromConfig.grepInvert],
    files: command.filters.map((filter) => normaliseFilter(filter, input.resolveFile)),
    testList: list('--test-list'),
    testListInvert: list('--test-list-invert'),
    browser: last(command.values.get('--browser')),
    shard: input.shard,
    unknownOptions: [...command.unknown],
    notComparable: ordered(reasons),
  };
}

function comparePatterns(a: SelectionPattern, b: SelectionPattern): number {
  const key = (pattern: SelectionPattern): string => `${pattern.from}\u0000${pattern.source}\u0000${pattern.flags}`;
  const [left, right] = [key(a), key(b)];
  return left < right ? -1 : left > right ? 1 : 0;
}

function uniquePatterns(patterns: readonly SelectionPattern[]): SelectionPattern[] {
  const seen = new Set<string>();
  return [...patterns].sort(comparePatterns).filter((pattern) => {
    const key = JSON.stringify([pattern.from, pattern.source, pattern.flags]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Sorted by code point (never by locale), each once. */
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/**
 * The selection as it is recorded: every text masked (`redact.env` values, home directories) before the script
 * label is cut, the lists sorted after masking, and its id computed on that form, so it holds no secret.
 */
export function sealSelection(selection: Selection, mask: (text: string) => string): Selection {
  const maybe = (text: string | null): string | null => (text === null ? null : mask(text));
  const patterns = (list: readonly SelectionPattern[]): SelectionPattern[] => uniquePatterns(list.map((pattern) => ({ ...pattern, source: mask(pattern.source) })));
  // Every key listed, in the order of the schema: report.json shows them in this order.
  const sealed: Selection = {
    id: null,
    source: selection.source,
    projects: selection.projects === null ? null : sortedUnique(selection.projects.map(mask)),
    noDeps: selection.noDeps,
    grep: patterns(selection.grep),
    grepInvert: patterns(selection.grepInvert),
    files: sortedUnique(selection.files.map(mask)),
    testList: maybe(selection.testList),
    testListInvert: maybe(selection.testListInvert),
    browser: maybe(selection.browser),
    repeatEach: selection.repeatEach,
    shard: selection.shard === null ? null : { current: selection.shard.current, total: selection.shard.total },
    config: maybe(selection.config),
    unknownOptions: [...new Set(selection.unknownOptions.map(mask))],
    script: selection.script === null ? null : cutText(mask(selection.script), MAX_SCRIPT),
    notComparable: [...selection.notComparable],
  };
  return { ...sealed, id: sealed.source === 'unknown' ? null : selectionId(sealed) };
}

/**
 * The id of a sealed selection: sha256 of the canonical JSON of what selects tests, first 16 hex characters.
 * The script label, the unknown options and the reasons not to compare are not in it.
 */
export function selectionId(selection: Selection): string {
  const pattern = (item: SelectionPattern): string[] => [item.from, item.source, item.flags];
  const canonical = JSON.stringify([
    SELECTION_VERSION,
    selection.source,
    selection.projects,
    selection.noDeps,
    selection.grep.map(pattern),
    selection.grepInvert.map(pattern),
    selection.files,
    selection.testList,
    selection.testListInvert,
    selection.repeatEach,
    selection.shard === null ? null : [selection.shard.current, selection.shard.total],
    selection.config,
    selection.browser,
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
