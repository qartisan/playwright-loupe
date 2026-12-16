import { expect, test } from '@playwright/test';

test.describe('retried twice by its describe block', () => {
  test.describe.configure({ retries: 2 });

  test('passes', () => {
    expect(1).toBe(1);
  });
});
