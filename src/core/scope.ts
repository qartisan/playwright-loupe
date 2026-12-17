import type { RunScope } from '../schema/v2.js';
import { isBelow } from './support.js';

/**
 * Best-effort detection of partial runs. What a reporter can see (checked
 * against Playwright 1.52–1.66):
 *
 * - CLI `--grep`, file filters, `--last-failed`, `--only-changed` and
 *   `--test-list` never reach the resolved config: the only trace is the
 *   command line (`config.argv` from 1.61, `process.argv` before). Up to 1.57
 *   Playwright's internal config held the parsed values; from 1.64 it does not.
 * - Two parts of the command line changed meaning: `-gv` is `--grep-invert` on
 *   1.52 and 1.53, `-g v` from 1.54; arguments after `--` are test filters
 *   before 1.61, dropped by Playwright from 1.61.
 * - `--project` is visible as `config.filteredProjects` from 1.64; earlier, the
 *   command line plus the projects present in the suite are used.
 * - `--no-deps` leaves `project.dependencies` / `teardown` untouched in the
 *   config reporters get: only the command line tells that they did not run.
 * - A `grep` / `grepInvert` in the config file is visible in the config.
 * - `test.only` is only visible through Playwright's internal `_only` flag.
 * - `default: false` on a project (1.64+) is only visible through Playwright's
 *   internal config; a plain run already leaves those projects out of
 *   `config.filteredProjects`.
 *
 * Limits are documented in docs/schema/v2.md ("Run scope").
 */

/** Reasons, in the order they are reported. */
export const SCOPE_REASONS = [
  'env',
  'file-filter',
  'grep',
  'project-filter',
  'last-failed',
  'only-changed',
  'test-list',
  'unknown-option',
  'only',
  'shard',
  'list',
] as const;
export type ScopeReason = (typeof SCOPE_REASONS)[number];

/** How `playwright test` parses an option; null when Loupe does not know it. */
export type OptionKind = 'flag' | 'value' | 'variadic' | 'optional' | 'choice';

/**
 * What an option does to the tests a run selects (`src/core/selection.ts`):
 *
 * - `select`: it chooses tests the same way on every run, and is part of the selection;
 * - `state`: what it selects depends on the moment (the last run, the working tree), so the run is never compared;
 * - `none`: it selects nothing (how tests run, report, or are shown).
 */
export type OptionRole = 'select' | 'state' | 'none';

interface OptionSpec {
  kind: OptionKind;
  role: OptionRole;
  /** The long name of a short option, under which its values are kept. */
  long?: string;
}

/*
 * Every `playwright test` option from Playwright 1.52 on, as commander parses
 * it, and its role. Options are never removed from the table, so an older
 * Playwright's are still recognised. `test/scope-options.integration.test.ts`
 * reads `playwright test --help` of the installed Playwright and fails when it
 * lists an option missing here, or one parsed differently: the "Playwright
 * latest" CI job and the weekly run catch a new option. An option missing here
 * makes the run partial (`unknown-option`), and never compared at run level.
 *
 * Kinds: `value` takes the next token, `--opt=value`, or a value attached to a
 * short name (`-gsmoke`). `variadic` (`--project <name...>`) takes, like
 * commander, every following token up to the next one starting with '-';
 * `--project=a` takes one. `optional` (`[ref]`) takes the next token unless it
 * starts with '-': `--shuffle nomatch` runs every test with the seed `nomatch`.
 * `choice` takes the next token only when it is one of its choices. `flag`
 * takes nothing.
 */
const OPTIONS: Readonly<Record<string, OptionSpec>> = {
  '--add-reporter': { kind: 'value', role: 'none' }, // 1.63
  // Another browser tests another surface: part of the selection.
  '--browser': { kind: 'value', role: 'select' },
  '-c': { kind: 'value', role: 'select', long: '--config' },
  // The selection keeps the config file's name, read from the resolved config.
  '--config': { kind: 'value', role: 'select' },
  // `--debug` was a flag before 1.60 (`--debug login.spec.ts` filters); from 1.60 it is `--debug [mode]`, and
  // commander rejects any other token, so the next token is the mode exactly when it is a choice, on every version.
  '--debug': { kind: 'choice', role: 'none' },
  '--fail-on-flaky-tests': { kind: 'flag', role: 'none' },
  '--forbid-only': { kind: 'flag', role: 'none' },
  '--fully-parallel': { kind: 'flag', role: 'none' },
  '--global-timeout': { kind: 'value', role: 'none' },
  '-g': { kind: 'value', role: 'select', long: '--grep' },
  '--grep': { kind: 'value', role: 'select' },
  // `--grep-invert` on every version; its short name is `-gv` on 1.52 and 1.53 (from 1.54, `-gv` is `-g v`), `-G` from 1.61.
  '-G': { kind: 'value', role: 'select', long: '--grep-invert' },
  '-gv': { kind: 'value', role: 'select', long: '--grep-invert' },
  '--grep-invert': { kind: 'value', role: 'select' },
  '--headed': { kind: 'flag', role: 'none' },
  '-h': { kind: 'flag', role: 'none', long: '--help' },
  '--help': { kind: 'flag', role: 'none' },
  '--ignore-snapshots': { kind: 'flag', role: 'none' },
  '-j': { kind: 'value', role: 'none', long: '--workers' },
  '--workers': { kind: 'value', role: 'none' },
  '--last-failed': { kind: 'flag', role: 'state' },
  // 1.61. Names the file `--last-failed` reads; alone, it selects nothing.
  '--last-failed-file': { kind: 'value', role: 'none' },
  '--list': { kind: 'flag', role: 'none' },
  // Read from the resolved config (`maxFailures`); a run it stopped is never compared.
  '--max-failures': { kind: 'value', role: 'none' },
  '--no-deps': { kind: 'flag', role: 'select' },
  '--only-changed': { kind: 'optional', role: 'state' },
  '--output': { kind: 'value', role: 'none' },
  '--pass-with-no-tests': { kind: 'flag', role: 'none' },
  '--project': { kind: 'variadic', role: 'select' },
  '--quiet': { kind: 'flag', role: 'none' },
  // Read from the resolved projects (`repeatEach`), which a config value sets as well.
  '--repeat-each': { kind: 'value', role: 'select' },
  '--reporter': { kind: 'value', role: 'none' },
  '--retries': { kind: 'value', role: 'none' },
  '--run-agents': { kind: 'value', role: 'none' }, // 1.60
  // Read from the resolved config (`shard`), which a config value sets as well.
  '--shard': { kind: 'value', role: 'select' },
  '--shuffle': { kind: 'optional', role: 'none' }, // 1.64
  // 1.56.
  '--test-list': { kind: 'value', role: 'select' },
  '--test-list-invert': { kind: 'value', role: 'select' },
  '--timeout': { kind: 'value', role: 'none' },
  '--trace': { kind: 'value', role: 'none' },
  '--tsconfig': { kind: 'value', role: 'none' },
  '--ui': { kind: 'flag', role: 'none' },
  '--ui-host': { kind: 'value', role: 'none' },
  '--ui-port': { kind: 'value', role: 'none' },
  '-u': { kind: 'optional', role: 'none', long: '--update-snapshots' },
  '--update-snapshots': { kind: 'optional', role: 'none' },
  '--update-source-method': { kind: 'value', role: 'none' },
  '-x': { kind: 'flag', role: 'none' },
};

const CHOICES: Readonly<Record<string, readonly string[]>> = { '--debug': ['inspector', 'cli'] };

/** `-gv` is `--grep-invert` before this version, `-g v` from it. */
const GV_UNTIL = '1.54';
/** From this version, arguments after `--` are not test filters (Playwright drops them). */
const DASH_DASH_IGNORED_FROM = '1.61';

function spec(name: string): OptionSpec | undefined {
  return Object.prototype.hasOwnProperty.call(OPTIONS, name) ? OPTIONS[name] : undefined;
}

/** The values a `choice` option takes; undefined for other options. */
export function optionChoices(name: string): readonly string[] | undefined {
  return Object.prototype.hasOwnProperty.call(CHOICES, name) ? CHOICES[name] : undefined;
}

export function optionKind(name: string): OptionKind | null {
  return spec(name)?.kind ?? null;
}

export function optionRole(name: string): OptionRole | null {
  return spec(name)?.role ?? null;
}

/** Every option name Loupe knows, short and long. */
export function knownOptions(): string[] {
  return Object.keys(OPTIONS);
}

export interface TestCommand {
  /** Positional arguments: file / line filters. */
  filters: string[];
  /** Option names used, as written (long form when given that way), e.g. '--grep', '-g'. */
  options: Set<string>;
  /** The values given, by long option name, in command-line order. */
  values: Map<string, string[]>;
  /** Options Loupe does not know, as written before any `=`, in order, each once. */
  unknown: string[];
}

/** What commander takes for an option rather than a value: '-' followed by anything. */
function isOptionLike(arg: string): boolean {
  return arg.length > 1 && arg.startsWith('-');
}

/**
 * Parses `playwright test` arguments from a full argv; null when the command
 * is not `test`. `version` is the Playwright version (`config.version`): it
 * decides what `-gv` means and whether arguments after `--` filter. Without it,
 * the latest Playwright is assumed.
 */
export function parseTestCommand(argv: readonly string[], version?: string): TestCommand | null {
  const args = argv.slice(2);
  if (args[0] !== 'test') return null;
  const command: TestCommand = { filters: [], options: new Set(), values: new Map(), unknown: [] };
  const before = (floor: string): boolean => version !== undefined && isBelow(version, floor);
  const add = (name: string, value: string): void => {
    const long = spec(name)?.long ?? name;
    command.values.set(long, [...(command.values.get(long) ?? []), value]);
  };
  for (let i = 1; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--') {
      if (before(DASH_DASH_IGNORED_FROM)) command.filters.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      command.filters.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = arg.startsWith('--') && equals !== -1 ? arg.slice(0, equals) : arg;
    // `-gv` as a name of its own (1.52, 1.53); later it is `-g` with the value `v`, as any attached short value.
    const gv = arg === '-gv' && before(GV_UNTIL);
    // Short options with an attached value, e.g. `-gsmoke`.
    const short = !gv && !arg.startsWith('--') && arg.length > 2 && optionKind(arg.slice(0, 2)) === 'value' ? arg.slice(0, 2) : null;
    if (short) {
      command.options.add(short);
      add(short, arg.slice(2));
      continue;
    }
    const option = spec(name);
    command.options.add(name);
    if (!option) {
      if (!command.unknown.includes(name)) command.unknown.push(name);
      // Its value, if it has one, is no file filter: the token after it is left out.
      if (name === arg && args[i + 1] !== undefined && !isOptionLike(args[i + 1] as string)) i++;
      continue;
    }
    if (name !== arg) {
      add(name, arg.slice(equals + 1));
      continue;
    }
    const next = args[i + 1];
    switch (option.kind) {
      case 'variadic':
        while (args[i + 1] !== undefined && !isOptionLike(args[i + 1] as string)) add(name, args[++i] as string);
        break;
      case 'value':
        if (next !== undefined) add(name, args[++i] as string);
        break;
      case 'optional':
        if (next !== undefined && !isOptionLike(next)) add(name, args[++i] as string);
        break;
      case 'choice':
        if (next !== undefined && optionChoices(name)?.includes(next)) add(name, args[++i] as string);
        break;
      default:
        break;
    }
  }
  return command;
}

export interface ProjectRef {
  name: string;
  dependencies: readonly string[];
  teardown?: string | undefined;
}

export interface ScopeInput {
  argv: readonly string[];
  /** The Playwright version (`config.version`), for the options whose meaning changed; the latest when absent. */
  version?: string | undefined;
  /** `grep` / `grepInvert` set in the config file (not their defaults). */
  configGrep: boolean;
  shard: boolean;
  /** All projects of the config. */
  projects: readonly ProjectRef[];
  /** `config.filteredProjects` names when Playwright exposes them (1.64+); empty under merge-reports. */
  filteredProjects: readonly string[] | undefined;
  /**
   * Names of the projects with `default: false` (Playwright 1.64+), read from
   * Playwright's internal config; undefined when it is not available.
   */
  nonDefaultProjects: readonly string[] | undefined;
  /** Names of the projects that have a suite in this run. */
  runProjects: readonly string[];
  /** A `test.only` / `describe.only` is in effect. */
  only: boolean;
}

/** Projects that run when `selected` are requested: their dependencies and teardowns included. */
export function withDependencies(selected: readonly string[], projects: readonly ProjectRef[]): Set<string> {
  const byName = new Map(projects.map((project) => [project.name, project]));
  const result = new Set<string>();
  const pending = [...selected];
  while (pending.length > 0) {
    const name = pending.pop() as string;
    if (result.has(name)) continue;
    result.add(name);
    const project = byName.get(name);
    if (!project) continue;
    pending.push(...project.dependencies);
    if (project.teardown) pending.push(project.teardown);
  }
  return result;
}

/**
 * The reference for a full run is the set of default projects: a project with
 * `default: false` only runs when selected with --project, and its absence
 * never makes a run partial.
 */
function hasProjectFilter(input: ScopeInput, command: TestCommand | null): boolean {
  const all = input.projects.map((project) => project.name);
  // merge-reports exposes an empty list: a real run always selects at least one project.
  if (input.filteredProjects && input.filteredProjects.length > 0) {
    // Without the internal flags, a plain `playwright test` already ran every default project.
    if (!input.nonDefaultProjects && command && !command.options.has('--project')) return false;
    // With --no-deps, dependencies and teardowns of the selected projects do not run.
    const running = command?.options.has('--no-deps')
      ? new Set(input.filteredProjects)
      : withDependencies(input.filteredProjects, input.projects);
    const nonDefault = new Set(input.nonDefaultProjects ?? []);
    return all.some((name) => !nonDefault.has(name) && !running.has(name));
  }
  if (!command?.options.has('--project')) return false;
  const running = new Set(input.runProjects);
  return all.some((name) => !running.has(name));
}

export function detectScopeReasons(input: ScopeInput): ScopeReason[] {
  const command = parseTestCommand(input.argv, input.version);
  const reasons = new Set<ScopeReason>();
  const has = (...names: string[]): boolean => names.some((name) => command?.options.has(name));

  if (command && command.filters.length > 0) reasons.add('file-filter');
  // By long name, so every short one counts (`-g`, `-G`, `-gv` on 1.52 and 1.53).
  if (input.configGrep || command?.values.has('--grep') || command?.values.has('--grep-invert')) reasons.add('grep');
  if (hasProjectFilter(input, command)) reasons.add('project-filter');
  if (has('--last-failed')) reasons.add('last-failed');
  if (has('--only-changed')) reasons.add('only-changed');
  if (has('--test-list', '--test-list-invert')) reasons.add('test-list');
  if (command && command.unknown.length > 0) reasons.add('unknown-option');
  if (input.only) reasons.add('only');
  if (input.shard) reasons.add('shard');
  // `--list` runs nothing: the report lists tests without results.
  if (has('--list')) reasons.add('list');

  return SCOPE_REASONS.filter((reason) => reasons.has(reason));
}

export const SCOPE_ENV = 'LOUPE_RUN_SCOPE';

/** Validates the LOUPE_RUN_SCOPE value; null when unset or empty. Throws on anything else than full / partial. */
export function parseScopeOverride(value: string | undefined): RunScope | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return null;
  if (trimmed === 'full' || trimmed === 'partial') return trimmed;
  throw new Error(`Loupe: invalid ${SCOPE_ENV}=${JSON.stringify(value)}. Expected "full" or "partial".`);
}

/**
 * Final scope: the override wins. A forced `full` has no reasons; a forced
 * `partial` reports 'env' followed by whatever was detected.
 */
export function resolveScope(
  detected: readonly ScopeReason[],
  override: RunScope | null,
): { scope: RunScope; scopeReasons: ScopeReason[] } {
  if (override === 'full') return { scope: 'full', scopeReasons: [] };
  if (override === 'partial') return { scope: 'partial', scopeReasons: ['env', ...detected] };
  return { scope: detected.length > 0 ? 'partial' : 'full', scopeReasons: [...detected] };
}
