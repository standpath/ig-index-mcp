import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_BASE_URL, LIVE_BASE_URL, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('defaults to the demo gateway and trading enabled', () => {
    const config = loadConfig({} as NodeJS.ProcessEnv);
    assert.equal(config.env, 'demo');
    assert.equal(config.baseUrl, DEMO_BASE_URL);
    assert.equal(config.readOnly, false);
    assert.equal(config.sessionVersion, 2);
    assert.equal(config.nonTradingPerMinute, 28);
    assert.equal(config.tradingPerMinute, 20);
  });

  it('selects the live gateway only when IG_ENV=live', () => {
    const config = loadConfig({ IG_ENV: 'live', IG_READ_ONLY: 'true', IG_SESSION_VERSION: '3' } as NodeJS.ProcessEnv);
    assert.equal(config.env, 'live');
    assert.equal(config.baseUrl, LIVE_BASE_URL);
    assert.equal(config.readOnly, true);
    assert.equal(config.sessionVersion, 3);
  });

  it('accepts IG_IDENTIFIER as the username', () => {
    const config = loadConfig({ IG_IDENTIFIER: 'alice', IG_API_KEY: 'k', IG_PASSWORD: 'p' } as NodeJS.ProcessEnv);
    assert.equal(config.username, 'alice');
  });

  it('rejects an unknown environment', () => {
    assert.throws(() => loadConfig({ IG_ENV: 'production' } as NodeJS.ProcessEnv), /IG_ENV/);
  });
});
