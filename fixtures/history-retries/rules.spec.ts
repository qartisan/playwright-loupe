import { expect, test } from '@playwright/test';

// Playwright 1.66 retry rules: the largest count is 3. The list is cast: the
// type of `describe.configure` still says number, and older versions do not
// have rules (the config runs this file only with LOUPE_FIXTURE_RULES).
test.describe('retried by rules', () => {
  test.describe.configure({ retries: [{ count: 1 }, { count: 3, condition: /a crash that never happens/ }] as never });

  test('passes', () => {
    expect(1).toBe(1);
  });
});
