import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createThrottle } from '../../src/throttle.js';

test('allows `max` attempts per key and window, then starts over', () => {
  const t = createThrottle({ max: 2, windowMs: 1000 });
  assert.equal(t.hit('a', 0), true);
  assert.equal(t.hit('a', 10), true);
  assert.equal(t.hit('a', 20), false);
  assert.equal(t.hit('b', 20), true, 'keys are independent');
  assert.equal(t.hit('a', 1000), true, 'new window');
});

test('clear() forgets the attempts of one key', () => {
  const t = createThrottle({ max: 1, windowMs: 1000 });
  t.hit('a', 0);
  t.clear('a');
  assert.equal(t.hit('a', 1), true);
});
