import type { AppConfig } from '../src/config.js';
import { DEMO_BASE_URL } from '../src/config.js';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    apiKey: 'test-api-key',
    username: 'test-user',
    password: 'super-secret-password',
    env: 'demo',
    baseUrl: DEMO_BASE_URL,
    sessionVersion: 2,
    readOnly: false,
    nonTradingPerMinute: 1_000_000,
    tradingPerMinute: 1_000_000,
    logLevel: 'silent',
    transport: 'stdio',
    httpHost: '127.0.0.1',
    httpPort: 3000,
    httpPath: '/mcp',
    ...overrides
  };
}

export function igPath(url: URL): string {
  const marker = '/gateway/deal';
  const index = url.pathname.indexOf(marker);
  return index >= 0 ? url.pathname.slice(index + marker.length) : url.pathname;
}

export function headerMap(init?: RequestInit): Headers {
  return new Headers(init?.headers);
}

export function jsonBody(init?: RequestInit): unknown {
  if (typeof init?.body !== 'string') return undefined;
  return JSON.parse(init.body) as unknown;
}
