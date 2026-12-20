import type { LoupeReport } from '../schema/v2.js';
import { scopeReasonLabel, selectionRows } from './selection.js';

/**
 * The Overview's Run details: run metadata from `run` and `generator`, as
 * label / value rows in four groups (Run, Code, Environment, Test selection). Empty values
 * are left out, never shown as "null" or "unknown", but for the uncommitted changes of a
 * known commit, which say "unknown" when Loupe could not tell. Pure functions, no DOM:
 * unit-tested in Node.
 */

/** CI provider ids of the core (src/core/metadata.ts) and their names. Unknown ids are shown as is. */
const CI_PROVIDER_NAMES: Record<string, string> = {
  'github-actions': 'GitHub Actions',
  gitlab: 'GitLab CI',
  'azure-pipelines': 'Azure Pipelines',
  circleci: 'CircleCI',
  jenkins: 'Jenkins',
  bitbucket: 'Bitbucket Pipelines',
  buildkite: 'Buildkite',
  travis: 'Travis CI',
};

/** Length of a short commit hash, everywhere in the report. */
export const SHORT_COMMIT_LENGTH = 7;

export interface RunDetail {
  label: string;
  value: string;
  /** The full value when `value` is shortened (the commit): tooltip and copy. */
  full?: string;
  /** Shown in monospace: the selection id. */
  code?: boolean;
}

function present(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export function scopeText(scope: LoupeReport['run']['scope'], reasons: readonly string[]): string {
  if (scope !== 'partial') return 'Full run';
  return reasons.length > 0 ? `Partial run: ${reasons.map(scopeReasonLabel).join(', ')}` : 'Partial run';
}

export function ciText(ci: boolean, provider: string | null): string {
  if (!ci) return 'No';
  const id = present(provider);
  return id === null ? 'Yes' : (CI_PROVIDER_NAMES[id] ?? id);
}

export function shardText(shard: LoupeReport['run']['shard']): string | null {
  return shard ? `${shard.current} of ${shard.total}` : null;
}

/**
 * Whether a run's working tree had uncommitted changes, in words, the same in Run details and in a selected run:
 * "unknown" when the report could not tell (null) or a run file did not say (absent).
 */
export function dirtyText(dirty: boolean | null | undefined): 'yes' | 'no' | 'unknown' {
  return dirty === true ? 'yes' : dirty === false ? 'no' : 'unknown';
}

export interface RunDetailGroup {
  title: 'Run' | 'Code' | 'Environment' | 'Test selection';
  rows: RunDetail[];
}

/** The rows in four groups, each in the brief's field order; a group without any row is left out. */
export function runDetails(report: Pick<LoupeReport, 'run' | 'generator'>): RunDetailGroup[] {
  const { run, generator } = report;
  const commit = present(run.git.commit);
  const groups: Array<{ title: RunDetailGroup['title']; rows: Array<RunDetail | null> }> = [
    {
      title: 'Run',
      rows: [
        // Only when the selection could not be read: otherwise the Test selection group says it, whole.
        run.selection.source === 'unknown' ? { label: 'Scope', value: scopeText(run.scope, run.scopeReasons) } : null,
        { label: 'CI', value: ciText(run.environment.ci, run.environment.ciProvider) },
        Number.isFinite(run.workers) ? { label: 'Workers', value: String(run.workers) } : null,
        text('Shard', shardText(run.shard)),
      ],
    },
    {
      title: 'Code',
      rows: [
        commit === null ? null : { label: 'Commit', value: commit.slice(0, SHORT_COMMIT_LENGTH), full: commit },
        text('Branch', run.git.branch),
        text('Repository', run.git.remote),
        // About the commit: shown only with it.
        commit === null ? null : { label: 'Uncommitted changes', value: dirtyText(run.git.dirty) },
      ],
    },
    {
      title: 'Environment',
      rows: [text('Playwright', run.playwrightVersion), text('Loupe', generator.version), text('Node', run.environment.nodeVersion), text('OS', run.environment.os)],
    },
    // Last, across the card: its values (greps, files) are the longest.
    { title: 'Test selection', rows: selectionRows(run.selection) },
  ];
  return groups
    .map(({ title, rows }) => ({ title, rows: rows.filter((row): row is RunDetail => row !== null) }))
    .filter((group) => group.rows.length > 0);
}

function text(label: string, value: string | null | undefined): RunDetail | null {
  const shown = present(value);
  return shown === null ? null : { label, value: shown };
}
