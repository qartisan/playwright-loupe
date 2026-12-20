/**
 * Variables of the CI providers that give git values, to Playwright (its CI info, GitHub Actions, GitLab, Jenkins)
 * and to Loupe (its CI variables). Emptied in a run that must take its git values from a repository the test
 * chose, whatever CI runs the suite.
 */
export const CI_GIT_VARIABLES = [
  'GITHUB_ACTIONS', 'GITHUB_SHA', 'GITHUB_HEAD_REF', 'GITHUB_REF_NAME', 'GITHUB_REF_TYPE', 'GITHUB_SERVER_URL', 'GITHUB_REPOSITORY',
  'GITLAB_CI', 'CI_COMMIT_SHA', 'CI_COMMIT_BRANCH', 'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME', 'CI_PROJECT_URL',
  'BUILD_SOURCEVERSION', 'BUILD_SOURCEBRANCHNAME', 'BUILD_REPOSITORY_URI',
  'CIRCLE_SHA1', 'CIRCLE_BRANCH', 'CIRCLE_REPOSITORY_URL',
  'JENKINS_URL', 'GIT_COMMIT', 'GIT_BRANCH', 'GIT_URL',
  'BITBUCKET_COMMIT', 'BITBUCKET_BRANCH', 'BITBUCKET_GIT_HTTP_ORIGIN',
  'BUILDKITE_COMMIT', 'BUILDKITE_BRANCH', 'BUILDKITE_REPO',
];

export const NO_CI: Record<string, string> = Object.fromEntries(CI_GIT_VARIABLES.map((name) => [name, '']));

/** git without the user's and the system's config: no hook, fsmonitor or identity of the machine. */
export const ISOLATED_GIT: Record<string, string> = { GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
