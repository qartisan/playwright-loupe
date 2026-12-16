import { expect, test } from '@playwright/test';

test('passes without retries', () => {
  expect(1).toBe(1);
});
