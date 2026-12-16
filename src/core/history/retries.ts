/** What `effectiveRetries` reads of the root suite of `onBegin`. */
export interface RetriesSuite {
  suites: ReadonlyArray<{
    project(): { name: string; retries: number } | undefined;
    allTests(): ReadonlyArray<{ retries: unknown }>;
  }>;
}

/**
 * The retries of each project of a run, as history records them: the largest
 * of `FullProject.retries` and the `TestCase.retries` of the project's tests,
 * read in `onBegin`. `FullProject.retries` does not see retries set in a
 * describe block (`test.describe.configure({ retries })`), but each test's
 * `retries` does. Read in `onBegin` because, with Playwright 1.66 retry rules,
 * a test's `retries` changes after each failed attempt; in `onBegin` it is the
 * largest count of the rules that apply to it. A project's tests from several
 * project suites (merge-reports) count together. Never throws: a value that is
 * not a number of retries is ignored.
 */
export function effectiveRetries(suite: RetriesSuite): Map<string, number> {
  const retries = new Map<string, number>();
  for (const projectSuite of suite.suites) {
    const project = projectSuite.project();
    if (!project) continue;
    let largest = Math.max(retries.get(project.name) ?? 0, count(project.retries));
    for (const test of projectSuite.allTests()) largest = Math.max(largest, count(test.retries));
    retries.set(project.name, largest);
  }
  return retries;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
