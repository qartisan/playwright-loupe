import type { RunScope } from '../schema/v1.js';

/**
 * Best-effort detection of partial runs. What a reporter can see (checked
 * against Playwright 1.52–1.66):
 *
 * - CLI `--grep`, file filters, `--last-failed`, `--only-changed` and
 *   `--test-list` never reach the resolved config: the only trace is the
 *   command line (`config.argv` from 1.61, `process.argv` before).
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
 * Limits are documented in docs/schema/v1.md ("Run scope").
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
  'only',
  'shard',
  'list',
] as const;
export type ScopeReason = (typeof SCOPE_REASONS)[number];

/*
 * Every `playwright test` option from Playwright 1.52 on, as commander parses
 * it. Options are never removed from the lists, so an older Playwright's are
 * still recognised. `test/scope-options.integration.test.ts` reads
 * `playwright test --help` of the installed Playwright and fails when it lists
 * an option missing here, or one parsed differently: the "Playwright latest"
 * CI job and the weekly run catch a new option. An option missing here is
 * taken as a flag, and a value after it as a file filter (a false `partial`).
 */

/** Options that take a value: the next token, `--opt=value`, or attached to a short one (`-gsmoke`). */
const VALUE_OPTIONS = new Set([
  '--add-reporter', // 1.63
  '--browser',
  '-c', '--config',
  '-g', '--grep',
  '-G', '--grep-invert', // --grep-invert 1.54, -G 1.61
  '--global-timeout',
  '-j', '--workers',
  '--last-failed-file', // 1.61
  '--max-failures',
  '--output',
  '--project',
  '--repeat-each',
  '--reporter',
  '--retries',
  '--run-agents', // 1.60
  '--shard',
  '--test-list', '--test-list-invert',
  '--timeout',
  '--trace',
  '--tsconfig',
  '--ui-host',
  '--ui-port',
  '--update-source-method',
]);

/**
 * Variadic options (`--project <name...>`): like commander, they take every
 * following token up to the next one starting with '-'. `--project=a` takes one.
 */
const VARIADIC_OPTIONS = new Set(['--project']);

/**
 * Options with an optional value (`[ref]`): like commander, they take the next
 * token unless it starts with '-'. `--shuffle nomatch` runs every test with
 * the seed `nomatch`: it is no file filter.
 */
const OPTIONAL_VALUE_OPTIONS = new Set([
  '--only-changed',
  '--shuffle', // 1.64
  '-u', '--update-snapshots',
]);

/**
 * Optional values restricted to choices: the next token is taken only when it
 * is one of them. `--debug` was a flag before 1.60 (`--debug login.spec.ts`
 * filters); from 1.60 it is `--debug [mode]`, and commander rejects any other
 * token, so the next token is the mode exactly when it is a choice, on every
 * version.
 */
const CHOICE_VALUE_OPTIONS = new Map<string, readonly string[]>([['--debug', ['inspector', 'cli']]]);

/** Options without a value. */
const FLAG_OPTIONS = new Set([
  '--fail-on-flaky-tests',
  '--forbid-only',
  '--fully-parallel',
  '--headed',
  '-h', '--help',
  '--ignore-snapshots',
  '--last-failed',
  '--list',
  '--no-deps',
  '--pass-with-no-tests',
  '--quiet',
  '--ui',
  '-x',
]);

/** How `playwright test` parses an option; null when Loupe does not know it (then taken as a flag). */
export type OptionKind = 'flag' | 'value' | 'variadic' | 'optional' | 'choice';

/** The values a `choice` option takes; undefined for other options. */
export function optionChoices(name: string): readonly string[] | undefined {
  return CHOICE_VALUE_OPTIONS.get(name);
}

export function optionKind(name: string): OptionKind | null {
  if (VARIADIC_OPTIONS.has(name)) return 'variadic';
  if (VALUE_OPTIONS.has(name)) return 'value';
  if (OPTIONAL_VALUE_OPTIONS.has(name)) return 'optional';
  if (CHOICE_VALUE_OPTIONS.has(name)) return 'choice';
  if (FLAG_OPTIONS.has(name)) return 'flag';
  return null;
}

export interface TestCommand {
  /** Positional arguments: file / line filters. */
  filters: string[];
  /** Option names used (long form when given that way), e.g. '--grep', '-g'. */
  options: Set<string>;
}

/** What commander takes for an option rather than a value: '-' followed by anything. */
function isOptionLike(arg: string): boolean {
  return arg.length > 1 && arg.startsWith('-');
}

/** Parses `playwright test` arguments from a full argv; null when the command is not `test`. */
export function parseTestCommand(argv: readonly string[]): TestCommand | null {
  const args = argv.slice(2);
  if (args[0] !== 'test') return null;
  const command: TestCommand = { filters: [], options: new Set() };
  for (let i = 1; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--') {
      command.filters.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      command.filters.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = arg.startsWith('--') && equals !== -1 ? arg.slice(0, equals) : arg;
    // Short options with an attached value, e.g. `-gsmoke`.
    const short = !arg.startsWith('--') && arg.length > 2 && VALUE_OPTIONS.has(arg.slice(0, 2)) ? arg.slice(0, 2) : null;
    if (short) {
      command.options.add(short);
      continue;
    }
    command.options.add(name);
    if (name !== arg) continue;
    const next = args[i + 1];
    switch (optionKind(name)) {
      case 'variadic':
        while (args[i + 1] !== undefined && !isOptionLike(args[i + 1] as string)) i++;
        break;
      case 'value':
        i++;
        break;
      case 'optional':
        if (next !== undefined && !isOptionLike(next)) i++;
        break;
      case 'choice':
        if (next !== undefined && CHOICE_VALUE_OPTIONS.get(name)?.includes(next)) i++;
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
function withDependencies(selected: readonly string[], projects: readonly ProjectRef[]): Set<string> {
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
  const command = parseTestCommand(input.argv);
  const reasons = new Set<ScopeReason>();
  const has = (...names: string[]): boolean => names.some((name) => command?.options.has(name));

  if (command && command.filters.length > 0) reasons.add('file-filter');
  if (input.configGrep || has('-g', '--grep', '-G', '--grep-invert')) reasons.add('grep');
  if (hasProjectFilter(input, command)) reasons.add('project-filter');
  if (has('--last-failed')) reasons.add('last-failed');
  if (has('--only-changed')) reasons.add('only-changed');
  if (has('--test-list', '--test-list-invert')) reasons.add('test-list');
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
