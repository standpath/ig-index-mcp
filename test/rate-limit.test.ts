import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RateLimiter } from '../src/ig/rate-limit.js';

describe('RateLimiter', () => {
  it('spaces requests across the minute allowance', async () => {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = new RateLimiter(
      { general: 2, trading: 2 },
      () => now,
      async (ms) => {
        sleeps.push(ms);
        now += ms;
      }
    );
    await limiter.acquire('general');
    await limiter.acquire('general');
    await limiter.acquire('general');
    assert.deepEqual(sleeps, [30_000, 30_000]);
  });
});
