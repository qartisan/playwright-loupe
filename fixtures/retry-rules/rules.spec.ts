import { expect, test } from '@playwright/test';
import { CONDITIONS } from './conditions.js';

// Failures that a retry rule's condition matches (RULEMATCH, BLOCKMATCH) or
// not. Intentional. The describe block's list is cast: the type of
// `describe.configure` still says number.

test('fails, matched', () => {
  throw new Error('Failed: RULEMATCH');
});

test('fails, not matched', () => {
  throw new Error('Failed: no rule names this');
});

test('flaky, matched', ({}, testInfo) => {
  if (testInfo.retry < 2) throw new Error(`Flaky: RULEMATCH on attempt ${testInfo.retry}`);
});

test('passes', () => {
  expect(1).toBe(1);
});

test.describe('block rules', () => {
  test.describe.configure({ retries: [{ count: 1, condition: CONDITIONS.describe }] as never });

  test('fails, matched', () => {
    throw new Error('Failed: BLOCKMATCH');
  });

  test('fails, not matched', () => {
    throw new Error('Failed: RULEMATCH, not a block rule');
  });
});
