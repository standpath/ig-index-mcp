import type { AppConfig } from '../config.js';
import { credentialsConfigured } from '../config.js';
import { scrubSecrets } from '../redact.js';
import { summarizeDealingRules, type DealingRulesSummary } from './dealing-rules.js';
import { IgApiError, IgConfigError, IgTransportError, TradingDisabledError, extractErrorCode, isAllowanceError } from './errors.js';
import { RateLimiter, type RateBucket } from './rate-limit.js';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface IgClientDeps {
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PublicSession {
  authenticated: boolean;
  environment: AppConfig['env'];
  baseUrl: string;
  readOnly: boolean;
  tradingToolsEnabled: boolean;
  sessionVersion: 2 | 3;
  credentialsConfigured: boolean;
  accountId: string | null;
  configuredAccountId: string | null;
  clientId: string | null;
  accountType: string | null;
  currencyIsoCode: string | null;
  dealingEnabled: boolean | null;
  lightstreamerEndpoint: string | null;
  trailingStopsEnabled: boolean | null;
  accounts: unknown;
}

export interface StreamingCredentials {
  endpoint: string;
  accountId: string;
  /** Lightstreamer password. Never log or return this from a tool. */
  password: string;
}

export interface DealResult {
  dealReference: string;
  confirmation?: unknown;
  confirmationPending?: boolean;
}

interface SessionState {
  version: 2 | 3;
  accountId: string;
  clientId?: string;
  lightstreamerEndpoint?: string;
  accountType?: string;
  dealingEnabled?: boolean;
  currencyIsoCode?: string;
  trailingStopsEnabled?: boolean;
  accounts?: unknown;
  cst?: string;
  securityToken?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
}

interface HttpResult {
  status: number;
  headers: Headers;
  body: unknown;
}

const CONFIRM_ATTEMPTS = 5;
const CONFIRM_INTERVAL_MS = 400;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function definedBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function joinUrl(base: string, path: string, query?: Record<string, string | number | boolean | undefined>): string {
  const trimmed = base.endsWith('/') ? base.slice(0, -1) : base;
  const url = new URL(`${trimmed}${path.startsWith('/') ? path : `/${path}`}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function encodePath(path: string): string {
  const suffix = path.startsWith('/') ? path.slice(1) : path;
  return `/${suffix.split('/').map((part) => encodeURIComponent(part)).join('/')}`;
}

async function readBody(response: Response): Promise<unknown> {
  const textBody = await response.text();
  if (!textBody) return null;
  try {
    return JSON.parse(textBody) as unknown;
  } catch {
    return { raw: textBody.slice(0, 300) };
  }
}

function dealReferenceOf(body: unknown, method: string, path: string): string {
  const reference = text(asRecord(body)?.dealReference);
  if (!reference) {
    throw new IgApiError(200, 'missing.dealReference', method, path, 'IG did not return a dealReference.');
  }
  return reference;
}

function isFinalConfirmation(body: unknown): boolean {
  const status = text(asRecord(body)?.dealStatus);
  return status === 'ACCEPTED' || status === 'REJECTED';
}

/**
 * IG REST client.
 *
 * v2 sessions send CST and X-SECURITY-TOKEN. v3 sessions send Authorization: Bearer
 * plus IG-ACCOUNT-ID, and refresh the access token before it expires. Streaming
 * always needs CST tokens, fetched with GET /session?fetchSessionTokens=true when
 * a v3 login did not return them.
 *
 * Credentials are held in memory and scrubbed from errors. They are never logged.
 */
export class IgClient {
  readonly config: AppConfig;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly limiter: RateLimiter;
  private session: SessionState | undefined;
  private authLock: Promise<void> | null = null;

  constructor(config: AppConfig, deps: IgClientDeps = {}) {
    this.config = config;
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.limiter = new RateLimiter(
      { general: config.nonTradingPerMinute, trading: config.tradingPerMinute },
      this.now,
      this.sleep
    );
  }

  get readOnly(): boolean {
    return this.config.readOnly;
  }

  publicSession(): PublicSession {
    const session = this.session;
    return {
      authenticated: this.hasUsableAuth(),
      environment: this.config.env,
      baseUrl: this.config.baseUrl,
      readOnly: this.config.readOnly,
      tradingToolsEnabled: !this.config.readOnly,
      sessionVersion: this.config.sessionVersion,
      credentialsConfigured: credentialsConfigured(this.config),
      accountId: session?.accountId ?? null,
      configuredAccountId: this.config.accountId ?? null,
      clientId: session?.clientId ?? null,
      accountType: session?.accountType ?? null,
      currencyIsoCode: session?.currencyIsoCode ?? null,
      dealingEnabled: session?.dealingEnabled ?? null,
      lightstreamerEndpoint: session?.lightstreamerEndpoint ?? null,
      trailingStopsEnabled: session?.trailingStopsEnabled ?? null,
      accounts: session?.accounts ?? null
    };
  }

  async login(): Promise<PublicSession> {
    await this.ensureAuth();
    return this.publicSession();
  }

  async logout(): Promise<{ loggedOut: true }> {
    if (this.session) {
      try {
        await this.raw('DELETE', '/session', { version: 1, auth: true, bucket: 'general' });
      } catch (error) {
        this.log(`IG logout request failed: ${this.describe(error)}`);
      }
    }
    this.session = undefined;
    return { loggedOut: true };
  }

  async switchAccount(accountId: string, makeDefault: boolean): Promise<PublicSession> {
    await this.ensureAuth();
    await this.switchUnlocked(accountId, makeDefault);
    return this.publicSession();
  }

  listAccounts(): Promise<unknown> {
    return this.request('GET', '/accounts', { version: 1, bucket: 'general' });
  }

  getPreferences(): Promise<unknown> {
    return this.request('GET', '/accounts/preferences', { version: 1, bucket: 'general' });
  }

  updatePreferences(trailingStopsEnabled: boolean): Promise<unknown> {
    return this.request('PUT', '/accounts/preferences', {
      version: 1,
      bucket: 'general',
      body: { trailingStopsEnabled }
    });
  }

  getApplications(): Promise<unknown> {
    return this.request('GET', '/operations/application', { version: 1, bucket: 'general' });
  }

  searchMarkets(searchTerm: string): Promise<unknown> {
    return this.request('GET', '/markets', { version: 1, bucket: 'general', query: { searchTerm } });
  }

  getMarkets(epics: string[], filter: 'ALL' | 'SNAPSHOT_ONLY' = 'ALL'): Promise<unknown> {
    return this.request('GET', '/markets', {
      version: 2,
      bucket: 'general',
      query: { epics: epics.join(','), filter }
    });
  }

  getMarket(epic: string): Promise<unknown> {
    return this.request('GET', encodePath(`/markets/${epic}`), { version: 3, bucket: 'general' });
  }

  async getDealingRules(epic: string): Promise<DealingRulesSummary> {
    return summarizeDealingRules(await this.getMarket(epic));
  }

  listCategories(): Promise<unknown> {
    return this.request('GET', '/categories', { version: 1, bucket: 'general' });
  }

  listCategoryInstruments(categoryId: string): Promise<unknown> {
    return this.request('GET', encodePath(`/categories/${categoryId}/instruments`), { version: 1, bucket: 'general' });
  }

  browseNavigation(nodeId?: string): Promise<unknown> {
    const path = nodeId ? encodePath(`/marketnavigation/${nodeId}`) : '/marketnavigation';
    return this.request('GET', path, { version: 1, bucket: 'general' });
  }

  getPrices(
    epic: string,
    query: {
      resolution?: string;
      from?: string;
      to?: string;
      max?: number;
      pageSize?: number;
      pageNumber?: number;
    }
  ): Promise<unknown> {
    return this.request('GET', encodePath(`/prices/${epic}`), {
      version: 3,
      bucket: 'general',
      query: {
        resolution: query.resolution,
        from: query.from,
        to: query.to,
        max: query.max,
        pageSize: query.pageSize,
        pageNumber: query.pageNumber
      }
    });
  }

  listPositions(): Promise<unknown> {
    return this.request('GET', '/positions', { version: 2, bucket: 'general' });
  }

  getPosition(dealId: string): Promise<unknown> {
    return this.request('GET', encodePath(`/positions/${dealId}`), { version: 2, bucket: 'general' });
  }

  getConfirmation(dealReference: string): Promise<unknown> {
    return this.request('GET', encodePath(`/confirms/${dealReference}`), { version: 1, bucket: 'general' });
  }

  openPosition(body: Record<string, unknown>, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('POST', '/positions/otc', 2, definedBody(body), waitForConfirmation);
  }

  amendPosition(dealId: string, body: Record<string, unknown>, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('PUT', encodePath(`/positions/otc/${dealId}`), 2, definedBody(body), waitForConfirmation);
  }

  closePosition(body: Record<string, unknown>, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('DELETE', '/positions/otc', 1, definedBody(body), waitForConfirmation);
  }

  listWorkingOrders(): Promise<unknown> {
    return this.request('GET', '/workingorders', { version: 2, bucket: 'general' });
  }

  createWorkingOrder(body: Record<string, unknown>, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('POST', '/workingorders/otc', 2, definedBody(body), waitForConfirmation);
  }

  amendWorkingOrder(dealId: string, body: Record<string, unknown>, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('PUT', encodePath(`/workingorders/otc/${dealId}`), 2, definedBody(body), waitForConfirmation);
  }

  deleteWorkingOrder(dealId: string, waitForConfirmation = true): Promise<DealResult> {
    return this.submitDeal('DELETE', encodePath(`/workingorders/otc/${dealId}`), 2, undefined, waitForConfirmation);
  }

  getActivity(query: {
    from?: string;
    to?: string;
    detailed?: boolean;
    dealId?: string;
    filter?: string;
    pageSize?: number;
  }): Promise<unknown> {
    return this.request('GET', '/history/activity', {
      version: 3,
      bucket: 'general',
      query: {
        from: query.from,
        to: query.to,
        detailed: query.detailed === undefined ? undefined : query.detailed ? 'true' : 'false',
        dealId: query.dealId,
        filter: query.filter,
        pageSize: query.pageSize
      }
    });
  }

  getTransactions(query: {
    type?: string;
    from?: string;
    to?: string;
    pageSize?: number;
    pageNumber?: number;
    maxSpanSeconds?: number;
  }): Promise<unknown> {
    return this.request('GET', '/history/transactions', {
      version: 2,
      bucket: 'general',
      query
    });
  }

  async getSentiment(marketIds: string[]): Promise<unknown> {
    if (marketIds.length === 1) {
      const id = marketIds[0];
      if (!id) throw new IgConfigError('A market id is required.');
      return this.request('GET', encodePath(`/clientsentiment/${id}`), { version: 1, bucket: 'general' });
    }
    return this.request('GET', '/clientsentiment', {
      version: 1,
      bucket: 'general',
      query: { marketIds: marketIds.join(',') }
    });
  }

  getRelatedSentiment(marketId: string): Promise<unknown> {
    return this.request('GET', encodePath(`/clientsentiment/related/${marketId}`), { version: 1, bucket: 'general' });
  }

  listWatchlists(): Promise<unknown> {
    return this.request('GET', '/watchlists', { version: 1, bucket: 'general' });
  }

  getWatchlist(watchlistId: string): Promise<unknown> {
    return this.request('GET', encodePath(`/watchlists/${watchlistId}`), { version: 1, bucket: 'general' });
  }

  createWatchlist(name: string, epics?: string[]): Promise<unknown> {
    return this.request('POST', '/watchlists', {
      version: 1,
      bucket: 'general',
      body: definedBody({ name, epics })
    });
  }

  addToWatchlist(watchlistId: string, epic: string): Promise<unknown> {
    return this.request('PUT', encodePath(`/watchlists/${watchlistId}`), {
      version: 1,
      bucket: 'general',
      body: { epic }
    });
  }

  removeFromWatchlist(watchlistId: string, epic: string): Promise<unknown> {
    return this.request('DELETE', encodePath(`/watchlists/${watchlistId}/${epic}`), { version: 1, bucket: 'general' });
  }

  deleteWatchlist(watchlistId: string): Promise<unknown> {
    return this.request('DELETE', encodePath(`/watchlists/${watchlistId}`), { version: 1, bucket: 'general' });
  }

  getRepeatDealingWindow(epic?: string): Promise<unknown> {
    return this.request('GET', '/repeat-dealing-window', {
      version: 1,
      bucket: 'general',
      query: { epic }
    });
  }

  /**
   * CST/XST pair for Lightstreamer. The password must not be logged or returned by a tool.
   */
  async getStreamingCredentials(): Promise<StreamingCredentials> {
    await this.ensureAuth();
    if (!this.session?.cst || !this.session.securityToken) {
      const result = await this.raw('GET', '/session', {
        version: 1,
        auth: true,
        bucket: 'general',
        query: { fetchSessionTokens: 'true' }
      });
      if (result.status < 200 || result.status >= 300) {
        throw new IgApiError(
          result.status,
          extractErrorCode(result.body),
          'GET',
          '/session',
          'Could not fetch CST session tokens for streaming.'
        );
      }
      this.absorbTokens(result);
      this.absorbBody(result.body);
    }
    const session = this.session;
    if (!session?.cst || !session.securityToken) {
      throw new IgConfigError(
        'Streaming needs CST and X-SECURITY-TOKEN. GET /session?fetchSessionTokens=true did not return them.'
      );
    }
    if (!session.lightstreamerEndpoint) {
      throw new IgConfigError('Login did not return lightstreamerEndpoint. Call ig_login and check the session.');
    }
    if (!session.accountId) {
      throw new IgConfigError('Login did not return an account id, which Lightstreamer requires as the user.');
    }
    return {
      endpoint: session.lightstreamerEndpoint,
      accountId: session.accountId,
      password: `CST-${session.cst}|XST-${session.securityToken}`
    };
  }

  private assertCanTrade(): void {
    if (this.config.readOnly) throw new TradingDisabledError();
  }

  private async submitDeal(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    version: number,
    body: Record<string, unknown> | undefined,
    waitForConfirmation: boolean
  ): Promise<DealResult> {
    this.assertCanTrade();
    const submitted = await this.request(method, path, { version, bucket: 'trading', body });
    const dealReference = dealReferenceOf(submitted, method, path);
    if (!waitForConfirmation) return { dealReference };
    const confirmation = await this.pollConfirmation(dealReference);
    return {
      dealReference,
      ...(confirmation.body !== undefined ? { confirmation: confirmation.body } : {}),
      ...(confirmation.pending ? { confirmationPending: true } : {})
    };
  }

  private async pollConfirmation(dealReference: string): Promise<{ body?: unknown; pending: boolean }> {
    let last: unknown;
    for (let attempt = 1; attempt <= CONFIRM_ATTEMPTS; attempt += 1) {
      try {
        last = await this.getConfirmation(dealReference);
        if (isFinalConfirmation(last)) return { body: last, pending: false };
      } catch (error) {
        const missing =
          error instanceof IgApiError && (error.status === 404 || error.errorCode.toLowerCase().includes('not-found'));
        if (!missing || attempt === CONFIRM_ATTEMPTS) throw error;
      }
      if (attempt < CONFIRM_ATTEMPTS) await this.sleep(CONFIRM_INTERVAL_MS);
    }
    return { body: last, pending: true };
  }

  private async request(
    method: string,
    path: string,
    options: {
      version: number;
      bucket: RateBucket;
      query?: Record<string, string | number | boolean | undefined>;
      body?: Record<string, unknown>;
    }
  ): Promise<unknown> {
    let authRetried = false;
    let limitRetried = false;
    for (;;) {
      await this.ensureAuth();
      await this.limiter.acquire(options.bucket);
      const result = await this.raw(method, path, { ...options, auth: true, skipLimit: true });
      if (result.status >= 200 && result.status < 300) {
        this.absorbTokens(result);
        return result.body;
      }
      const code = this.scrub(extractErrorCode(result.body));
      if (result.status === 401 && !authRetried) {
        authRetried = true;
        this.session = undefined;
        this.log(`IG session rejected on ${method} ${path}; signing in again`);
        continue;
      }
      if (result.status === 403 && isAllowanceError(code) && !limitRetried) {
        limitRetried = true;
        const delay = this.allowanceDelay();
        this.log(`IG rate limit ${code} on ${method} ${path}; waiting ${delay}ms`);
        await this.sleep(delay);
        continue;
      }
      const retried = limitRetried ? ' Retried once after the rate-limit window.' : '';
      throw new IgApiError(result.status, code, method, path, `IG API ${result.status} ${code} (${method} ${path}).${retried}`);
    }
  }

  private async ensureAuth(): Promise<void> {
    if (this.hasUsableAuth()) return;
    if (!this.authLock) {
      this.authLock = this.establishSession().finally(() => {
        this.authLock = null;
      });
    }
    await this.authLock;
    if (!this.hasUsableAuth()) {
      throw new IgConfigError('IG login did not produce a usable session.');
    }
  }

  private async establishSession(): Promise<void> {
    this.requireCredentials();
    if (this.session?.version === 3 && this.session.refreshToken) {
      try {
        await this.refreshUnlocked();
        if (this.hasUsableAuth()) {
          await this.maybeSwitchAccount();
          return;
        }
      } catch (error) {
        this.log(`IG OAuth refresh failed; logging in again: ${this.describe(error)}`);
      }
    }
    await this.loginUnlocked();
    await this.maybeSwitchAccount();
  }

  private requireCredentials(): void {
    const missing: string[] = [];
    if (!this.config.apiKey) missing.push('IG_API_KEY');
    if (!this.config.username) missing.push('IG_USERNAME');
    if (!this.config.password) missing.push('IG_PASSWORD');
    if (missing.length > 0) {
      throw new IgConfigError(`Missing ${missing.join(', ')}. Set them in the environment or a .env file.`);
    }
  }

  private async loginUnlocked(): Promise<void> {
    this.requireCredentials();
    const version = this.config.sessionVersion;
    const result = await this.raw('POST', '/session', {
      version,
      auth: false,
      bucket: 'general',
      body: {
        identifier: this.config.username,
        password: this.config.password
      }
    });
    if (result.status < 200 || result.status >= 300) {
      const code = this.scrub(extractErrorCode(result.body));
      throw new IgApiError(
        result.status,
        code,
        'POST',
        '/session',
        `IG login failed (${result.status} ${code}). Check the API key, username, password, and that IG_ENV matches the key (demo or live).`
      );
    }
    this.session = this.sessionFromLogin(result, version);
    this.log(`IG session ready env=${this.config.env} account=${this.session.accountId || 'unknown'} version=${version}`);
  }

  private async refreshUnlocked(): Promise<void> {
    const refresh = this.session?.refreshToken;
    if (!refresh) throw new IgConfigError('No IG refresh token is stored.');
    const result = await this.raw('POST', '/session/refresh-token', {
      version: 1,
      auth: false,
      bucket: 'general',
      body: { refresh_token: refresh }
    });
    if (result.status < 200 || result.status >= 300) {
      throw new IgApiError(result.status, this.scrub(extractErrorCode(result.body)), 'POST', '/session/refresh-token');
    }
    const tokenRecord = asRecord(asRecord(result.body)?.oauthToken) ?? asRecord(result.body);
    const accessToken = text(tokenRecord?.access_token);
    const refreshToken = text(tokenRecord?.refresh_token);
    if (!accessToken || !refreshToken || !this.session) {
      throw new IgApiError(result.status, 'missing.oauth.token', 'POST', '/session/refresh-token');
    }
    this.session.accessToken = accessToken;
    this.session.refreshToken = refreshToken;
    this.session.tokenType = text(tokenRecord?.token_type) ?? this.session.tokenType ?? 'Bearer';
    this.session.expiresAt = this.now() + expiresInSeconds(tokenRecord) * 1000;
    this.absorbTokens(result);
  }

  private async maybeSwitchAccount(): Promise<void> {
    const wanted = this.config.accountId;
    if (!wanted || !this.session || this.session.accountId === wanted) return;
    await this.switchUnlocked(wanted, false);
  }

  private async switchUnlocked(accountId: string, makeDefault: boolean): Promise<void> {
    const result = await this.raw('PUT', '/session', {
      version: 1,
      auth: true,
      bucket: 'general',
      body: { accountId, defaultAccount: makeDefault }
    });
    if (result.status < 200 || result.status >= 300) {
      throw new IgApiError(result.status, this.scrub(extractErrorCode(result.body)), 'PUT', '/session');
    }
    if (this.session) {
      this.session.accountId = accountId;
      this.absorbTokens(result);
      this.absorbBody(result.body);
    }
  }

  private sessionFromLogin(result: HttpResult, version: 2 | 3): SessionState {
    const body = asRecord(result.body) ?? {};
    const reroute = text(body.reroutingEnvironment);
    if (reroute) {
      throw new IgApiError(
        result.status,
        'rerouting.required',
        'POST',
        '/session',
        `IG asked for a different gateway (${reroute}). Set IG_BASE_URL to that origin and log in again.`
      );
    }
    const cst = result.headers.get('cst') ?? undefined;
    const securityToken = result.headers.get('x-security-token') ?? undefined;
    const oauth = asRecord(body.oauthToken);
    const accountId = text(body.currentAccountId) ?? text(body.accountId) ?? this.config.accountId ?? '';
    const session: SessionState = {
      version,
      accountId,
      ...(text(body.clientId) ? { clientId: text(body.clientId) } : {}),
      ...(text(body.lightstreamerEndpoint) ? { lightstreamerEndpoint: text(body.lightstreamerEndpoint) } : {}),
      ...(text(body.accountType) ? { accountType: text(body.accountType) } : {}),
      ...(typeof body.dealingEnabled === 'boolean' ? { dealingEnabled: body.dealingEnabled } : {}),
      ...(text(body.currencyIsoCode) ? { currencyIsoCode: text(body.currencyIsoCode) } : {}),
      ...(typeof body.trailingStopsEnabled === 'boolean' ? { trailingStopsEnabled: body.trailingStopsEnabled } : {}),
      ...(body.accounts !== undefined ? { accounts: body.accounts } : {}),
      ...(cst ? { cst } : {}),
      ...(securityToken ? { securityToken } : {})
    };
    if (version === 3) {
      const accessToken = text(oauth?.access_token);
      const refreshToken = text(oauth?.refresh_token);
      if (!accessToken || !refreshToken) {
        throw new IgApiError(result.status, 'missing.oauth.token', 'POST', '/session', 'v3 login did not return an OAuth token.');
      }
      session.accessToken = accessToken;
      session.refreshToken = refreshToken;
      session.tokenType = text(oauth?.token_type) ?? 'Bearer';
      session.expiresAt = this.now() + expiresInSeconds(oauth) * 1000;
    } else if (!cst || !securityToken) {
      throw new IgApiError(
        result.status,
        'missing.session.tokens',
        'POST',
        '/session',
        'v2 login did not return CST and X-SECURITY-TOKEN headers.'
      );
    }
    return session;
  }

  private absorbTokens(result: HttpResult): void {
    if (!this.session) return;
    const cst = result.headers.get('cst');
    const securityToken = result.headers.get('x-security-token');
    if (cst) this.session.cst = cst;
    if (securityToken) this.session.securityToken = securityToken;
  }

  private absorbBody(body: unknown): void {
    if (!this.session) return;
    const record = asRecord(body);
    if (!record) return;
    const endpoint = text(record.lightstreamerEndpoint);
    const accountId = text(record.currentAccountId) ?? text(record.accountId);
    if (endpoint) this.session.lightstreamerEndpoint = endpoint;
    if (accountId) this.session.accountId = accountId;
    if (typeof record.dealingEnabled === 'boolean') this.session.dealingEnabled = record.dealingEnabled;
  }

  private hasUsableAuth(): boolean {
    const session = this.session;
    if (!session) return false;
    if (session.version === 3) {
      return Boolean(session.accessToken && session.expiresAt !== undefined && session.expiresAt - 10_000 > this.now());
    }
    return Boolean(session.cst && session.securityToken);
  }

  private allowanceDelay(): number {
    const into = this.now() % 60_000;
    return 60_000 - into + 250;
  }

  private async raw(
    method: string,
    path: string,
    options: {
      version: number;
      auth: boolean;
      bucket: RateBucket;
      query?: Record<string, string | number | boolean | undefined>;
      body?: Record<string, unknown>;
      skipLimit?: boolean;
    }
  ): Promise<HttpResult> {
    if (!options.skipLimit) await this.limiter.acquire(options.bucket);
    const headers = new Headers();
    headers.set('Accept', 'application/json; charset=UTF-8');
    headers.set('Version', String(options.version));
    if (!this.config.apiKey) throw new IgConfigError('Missing IG_API_KEY.');
    headers.set('X-IG-API-KEY', this.config.apiKey);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json; charset=UTF-8');
    if (options.auth && this.session) {
      if (this.session.version === 3 && this.session.accessToken) {
        headers.set('Authorization', `${this.session.tokenType ?? 'Bearer'} ${this.session.accessToken}`);
        if (this.session.accountId) headers.set('IG-ACCOUNT-ID', this.session.accountId);
      } else {
        if (this.session.cst) headers.set('CST', this.session.cst);
        if (this.session.securityToken) headers.set('X-SECURITY-TOKEN', this.session.securityToken);
        if (this.session.accountId) headers.set('IG-ACCOUNT-ID', this.session.accountId);
      }
    }
    const url = joinUrl(this.config.baseUrl, path, options.query);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
      });
    } catch (error) {
      throw new IgTransportError(this.scrub(error instanceof Error ? error.message : 'IG request failed'));
    }
    return { status: response.status, headers: response.headers, body: await readBody(response) };
  }

  private secrets(): string[] {
    return [this.config.apiKey, this.config.username, this.config.password, this.session?.cst, this.session?.securityToken, this.session?.accessToken, this.session?.refreshToken].filter(
      (value): value is string => Boolean(value)
    );
  }

  private scrub(text: string): string {
    return scrubSecrets(text, this.secrets());
  }

  private describe(error: unknown): string {
    if (error instanceof Error) return this.scrub(error.message);
    return 'unknown error';
  }

  private log(message: string): void {
    if (this.config.logLevel === 'silent') return;
    console.error(`[ig-index-mcp] ${this.scrub(message)}`);
  }
}

function expiresInSeconds(oauth: Record<string, unknown> | undefined): number {
  const raw = oauth?.expires_in;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 60;
}
