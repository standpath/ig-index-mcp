export type RateBucket = 'general' | 'trading';

/**
 * Serial token spacing. IG publishes per-minute allowances; this stays under them
 * by waiting until the next slot instead of bursting and then receiving HTTP 403.
 */
export class RateLimiter {
  private nextAt: Record<RateBucket, number> = { general: 0, trading: 0 };
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly perMinute: Record<RateBucket, number>,
    private readonly now: () => number,
    private readonly sleep: (ms: number) => Promise<void>
  ) {}

  acquire(bucket: RateBucket): Promise<void> {
    const run = this.chain.then(async () => {
      const interval = 60_000 / this.perMinute[bucket];
      const now = this.now();
      const start = Math.max(now, this.nextAt[bucket]);
      const wait = start - now;
      if (wait > 0) await this.sleep(wait);
      this.nextAt[bucket] = start + interval;
    });
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }
}
