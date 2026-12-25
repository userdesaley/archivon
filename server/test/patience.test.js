import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Patience } from '../src/shared/patience.js';

test('a sleep or a jump of the clock uses up only a little patience', () => {
  let now = 0;
  const p = new Patience(60_000, { now: () => now });
  now += 22 * 3_600_000;
  assert.equal(p.over, false, 'asleep for 22 hours');
  now -= 3_600_000;
  assert.equal(p.over, false);
  for (let i = 0; i < 49; i += 1) { now += 1_000; assert.equal(p.over, false, `after ${i} s`); }
  now += 1_000;
  assert.equal(p.over, true);
  assert.equal(new Patience(0).over, true);
});
