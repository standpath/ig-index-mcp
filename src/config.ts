export const DEMO_BASE_URL = 'https://demo-api.ig.com/gateway/deal';
export const LIVE_BASE_URL = 'https://api.ig.com/gateway/deal';

export type IgEnvironment = 'demo' | 'live';
export type SessionVersion = 2 | 3;
export type LogLevel = 'silent' | 'info' | 'debug';
export type McpTransport = 'stdio' | 'http';

export interface AppConfig {
  apiKey?: string;
  username?: string;
  password?: string;
  accountId?: string;
  env: IgEnvironment;
  baseUrl: string;
  sessionVersion: SessionVersion;
  readOnly: boolean;
  nonTradingPerMinute: number;
  tradingPerMinute: number;
  logLevel: LogLevel;
  transport: McpTransport;
  httpHost: string;
  httpPort: number;
  httpPath: string;
}

function optional(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function flag(name: string, fallback: boolean): boolean {
  const value = optional(name);
  if (value === undefined) return fallback;
  const normalized = value.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`${name} must be true or false.`);
}

function integer(name: string, fallback: number, min: number, max: number): number {
  const value = optional(name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const previous = process.env;
  if (env !== process.env) {
    process.env = env;
  }
  try {
    const environment = (optional('IG_ENV') ?? 'demo').toLowerCase();
    if (environment !== 'demo' && environment !== 'live') {
      throw new Error('IG_ENV must be demo or live.');
    }
    const sessionRaw = optional('IG_SESSION_VERSION') ?? '2';
    if (sessionRaw !== '2' && sessionRaw !== '3') {
      throw new Error('IG_SESSION_VERSION must be 2 or 3.');
    }
    const logRaw = (optional('IG_LOG') ?? 'info').toLowerCase();
    if (logRaw !== 'silent' && logRaw !== 'info' && logRaw !== 'debug') {
      throw new Error('IG_LOG must be silent, info, or debug.');
    }
    const transportRaw = (optional('MCP_TRANSPORT') ?? 'stdio').toLowerCase();
    if (transportRaw !== 'stdio' && transportRaw !== 'http') {
      throw new Error('MCP_TRANSPORT must be stdio or http.');
    }
    const httpPath = optional('MCP_HTTP_PATH') ?? '/mcp';
    if (!httpPath.startsWith('/')) {
      throw new Error('MCP_HTTP_PATH must start with /.');
    }
    return {
      apiKey: optional('IG_API_KEY'),
      username: optional('IG_USERNAME') ?? optional('IG_IDENTIFIER'),
      password: optional('IG_PASSWORD'),
      accountId: optional('IG_ACCOUNT_ID'),
      env: environment,
      baseUrl: optional('IG_BASE_URL') ?? (environment === 'live' ? LIVE_BASE_URL : DEMO_BASE_URL),
      sessionVersion: sessionRaw === '3' ? 3 : 2,
      readOnly: flag('IG_READ_ONLY', false),
      nonTradingPerMinute: integer('IG_NON_TRADING_PER_MINUTE', 28, 1, 10_000),
      tradingPerMinute: integer('IG_TRADING_PER_MINUTE', 20, 1, 10_000),
      logLevel: logRaw,
      transport: transportRaw,
      httpHost: optional('MCP_HTTP_HOST') ?? '127.0.0.1',
      httpPort: integer('MCP_HTTP_PORT', 3000, 1, 65535),
      httpPath
    };
  } finally {
    process.env = previous;
  }
}

export function credentialsConfigured(config: AppConfig): boolean {
  return Boolean(config.apiKey && config.username && config.password);
}
