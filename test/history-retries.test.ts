import { describe, expect, it } from 'vitest';
import { effectiveRetries, type RetriesSuite } from '../src/core/history/retries.js';

/** A root suite of `onBegin`: one project suite per entry, with its tests' `retries`. */
function suite(...projects: Array<{ name: string; retries: number; tests: unknown[] }>): RetriesSuite {
  return {
    suites: projects.map((project) => ({
      project: () => ({ name: project.name, retries: project.retries }),
      allTests: () => project.tests.map((retries) => ({ retries })),
    })),
  };
}

describe('effectiveRetries', () => {
  it("takes the project's retries when no test has more", () => {
    expect(effectiveRetries(suite({ name: 'a', retries: 2, tests: [2, 2] }))).toEqual(new Map([['a', 2]]));
    expect(effectiveRetries(suite({ name: 'a', retries: 0, tests: [0] }))).toEqual(new Map([['a', 0]]));
  });

  it('takes the retries of a test when a describe block gives it more than its project', () => {
    expect(effectiveRetries(suite({ name: 'a', retries: 0, tests: [0, 3, 1] }, { name: 'b', retries: 1, tests: [0] }))).toEqual(
      new Map([
        ['a', 3],
        ['b', 1],
      ]),
    );
  });

  it('counts the suites of one project together (merge-reports)', () => {
    expect(effectiveRetries(suite({ name: 'a', retries: 0, tests: [2] }, { name: 'a', retries: 0, tests: [1] }))).toEqual(new Map([['a', 2]]));
  });

  it('ignores what is not a number of retries, and a suite without a project', () => {
    const odd = suite({ name: 'a', retries: 1, tests: [undefined, '4', -1, Number.NaN, [{ count: 9 }]] });
    expect(effectiveRetries(odd)).toEqual(new Map([['a', 1]]));
    expect(effectiveRetries({ suites: [{ project: () => undefined, allTests: () => [{ retries: 5 }] }] })).toEqual(new Map());
  });
});
