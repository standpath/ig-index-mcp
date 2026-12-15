import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IgClient } from '../src/ig/client.js';
import { TradingDisabledError } from '../src/ig/errors.js';
import { headerMap, igPath, jsonBody, testConfig } from './helpers.js';

interface Route {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

function install(handler: (path: string, init: RequestInit | undefined, url: URL) => Route) {
  const calls: Array<{ path: string; method: string; version: string | null; body: unknown; headers: Headers; url: URL }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = headerMap(init);
    const path = igPath(url);
    calls.push({
      path,
      method: init?.method ?? 'GET',
      version: headers.get('version'),
      body: jsonBody(init),
      headers,
      url
    });
    const route = handler(path, init, url);
    return new Response(route.body === undefined ? '' : JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: route.headers
    });
  };
  return { fetchImpl, calls };
}

const loginBody = {
  currentAccountId: 'ACCT1',
  lightstreamerEndpoint: 'https://demo-apd.marketdatasystems.com',
  accountType: 'SPREADBET',
  dealingEnabled: true,
  currencyIsoCode: 'GBP',
  clientId: 'client-1',
  accounts: [{ accountId: 'ACCT1', accountName: 'Spread bet', preferred: true }]
};

describe('IgClient', () => {
  it('logs in with v2 and sends CST on the next call without logging the password', async () => {
    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst-token', 'X-SECURITY-TOKEN': 'xst-token' } };
      }
      if (path === '/accounts') return { body: { accounts: [{ accountId: 'ACCT1' }] } };
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    try {
      const client = new IgClient(testConfig({ logLevel: 'info' }), { fetch: fetchImpl });
      const session = await client.login();
      assert.equal(session.accountId, 'ACCT1');
      assert.equal(session.lightstreamerEndpoint, 'https://demo-apd.marketdatasystems.com');
      assert.equal(JSON.stringify(session).includes('cst-token'), false);
      assert.equal(JSON.stringify(session).includes('super-secret-password'), false);
      await client.listAccounts();
      const login = calls[0];
      assert.ok(login);
      assert.equal(login.method, 'POST');
      assert.equal(login.version, '2');
      assert.deepEqual(login.body, { identifier: 'test-user', password: 'super-secret-password' });
      const accounts = calls[1];
      assert.ok(accounts);
      assert.equal(accounts.headers.get('cst'), 'cst-token');
      assert.equal(accounts.headers.get('x-security-token'), 'xst-token');
      assert.equal(accounts.headers.get('x-ig-api-key'), 'test-api-key');
      assert.equal(logs.join('\n').includes('super-secret-password'), false);
      assert.equal(logs.join('\n').includes('cst-token'), false);
    } finally {
      console.error = original;
    }
  });

  it('refreshes a v3 access token before it expires', async () => {
    let now = 1_000;
    let accounts = 0;
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return {
          body: {
            ...loginBody,
            oauthToken: {
              access_token: 'access-1',
              refresh_token: 'refresh-1',
              expires_in: '60',
              token_type: 'Bearer'
            }
          }
        };
      }
      if (path === '/session/refresh-token') {
        return { body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: '60', token_type: 'Bearer' } };
      }
      if (path === '/accounts') {
        accounts += 1;
        return { body: { accounts: [{ accountId: 'ACCT1', n: accounts }] } };
      }
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig({ sessionVersion: 3 }), { fetch: fetchImpl, now: () => now });
    await client.listAccounts();
    now = 56_000;
    await client.listAccounts();
    const refresh = calls.find((call) => call.path === '/session/refresh-token');
    assert.ok(refresh);
    assert.deepEqual(refresh.body, { refresh_token: 'refresh-1' });
    const secondAccounts = calls.filter((call) => call.path === '/accounts').at(-1);
    assert.equal(secondAccounts?.headers.get('authorization'), 'Bearer access-2');
    assert.equal(secondAccounts?.headers.get('ig-account-id'), 'ACCT1');
    assert.equal(JSON.stringify(client.publicSession()).includes('access-2'), false);
    assert.equal(JSON.stringify(client.publicSession()).includes('refresh-1'), false);
  });

  it('logs in again after a 401 and retries the request once', async () => {
    let accounts = 0;
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'xst' } };
      }
      if (path === '/accounts') {
        accounts += 1;
        if (accounts === 1) return { status: 401, body: { errorCode: 'error.security.client-token-invalid' } };
        return { body: { accounts: [] } };
      }
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig(), { fetch: fetchImpl });
    const body = await client.listAccounts();
    assert.deepEqual(body, { accounts: [] });
    assert.equal(calls.filter((call) => call.path === '/session' && call.method === 'POST').length, 2);
  });

  it('waits and retries once when IG reports an allowance error', async () => {
    let hits = 0;
    const sleeps: number[] = [];
    const { fetchImpl } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'xst' } };
      }
      if (path === '/markets') {
        hits += 1;
        if (hits === 1) return { status: 403, body: { errorCode: 'error.public-api.exceeded-account-allowance' } };
        return { body: { markets: [] } };
      }
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig(), {
      fetch: fetchImpl,
      now: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });
    const markets = await client.searchMarkets('FTSE');
    assert.deepEqual(markets, { markets: [] });
    assert.ok(sleeps.some((ms) => ms >= 60_000));
  });

  it('does not call IG when trading is disabled', async () => {
    let called = false;
    const { fetchImpl } = install(() => {
      called = true;
      return { status: 500, body: { errorCode: 'should-not-run' } };
    });
    const client = new IgClient(testConfig({ readOnly: true }), { fetch: fetchImpl });
    await assert.rejects(
      () => client.openPosition({ epic: 'IX.D.FTSE.DAILY.IP', direction: 'BUY', size: 1 }),
      (error: unknown) => error instanceof TradingDisabledError
    );
    assert.equal(called, false);
  });

  it('submits an OTC position and polls the confirmation', async () => {
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'xst' } };
      }
      if (path === '/positions/otc' && init?.method === 'POST') return { body: { dealReference: 'REF1' } };
      if (path === '/confirms/REF1') {
        return { body: { dealId: 'DEAL1', dealReference: 'REF1', dealStatus: 'ACCEPTED', reason: 'SUCCESS' } };
      }
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig(), { fetch: fetchImpl });
    const result = await client.openPosition({
      epic: 'IX.D.FTSE.DAILY.IP',
      expiry: 'DFB',
      direction: 'BUY',
      size: 1,
      currencyCode: 'GBP',
      orderType: 'MARKET',
      forceOpen: true,
      guaranteedStop: false,
      stopDistance: 8,
      level: undefined
    });
    assert.equal(result.dealReference, 'REF1');
    assert.equal((result.confirmation as { dealStatus?: string }).dealStatus, 'ACCEPTED');
    const order = calls.find((call) => call.path === '/positions/otc');
    assert.equal(order?.version, '2');
    assert.equal((order?.body as { orderType?: string }).orderType, 'MARKET');
    assert.equal((order?.body as { level?: unknown }).level, undefined);
  });

  it('creates a working order with the IG type field', async () => {
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'xst' } };
      }
      if (path === '/workingorders/otc' && init?.method === 'POST') return { body: { dealReference: 'WO1' } };
      if (path === '/confirms/WO1') return { body: { dealStatus: 'ACCEPTED', dealReference: 'WO1' } };
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig(), { fetch: fetchImpl });
    await client.createWorkingOrder(
      {
        epic: 'IX.D.FTSE.DAILY.IP',
        expiry: '-',
        direction: 'BUY',
        size: 1,
        currencyCode: 'GBP',
        level: 8000,
        type: 'LIMIT',
        timeInForce: 'GOOD_TILL_CANCELLED',
        guaranteedStop: false,
        forceOpen: true
      },
      false
    );
    const order = calls.find((call) => call.path === '/workingorders/otc');
    assert.equal((order?.body as { type?: string }).type, 'LIMIT');
    assert.equal(calls.some((call) => call.path.startsWith('/confirms/')), false);
  });

  it('closes a position with DELETE and switches accounts', async () => {
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return { body: loginBody, headers: { CST: 'cst-1', 'X-SECURITY-TOKEN': 'xst-1' } };
      }
      if (path === '/session' && init?.method === 'PUT') {
        return { body: { dealingEnabled: true }, headers: { CST: 'cst-2', 'X-SECURITY-TOKEN': 'xst-2' } };
      }
      if (path === '/positions/otc' && init?.method === 'DELETE') return { body: { dealReference: 'CLOSE1' } };
      if (path === '/accounts') return { body: { accounts: [] } };
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig(), { fetch: fetchImpl });
    await client.switchAccount('ACCT2', false);
    await client.closePosition({ dealId: 'DEAL1', direction: 'SELL', size: 1, orderType: 'MARKET' }, false);
    const switched = calls.find((call) => call.method === 'PUT');
    assert.deepEqual(switched?.body, { accountId: 'ACCT2', defaultAccount: false });
    const close = calls.find((call) => call.path === '/positions/otc');
    assert.equal(close?.method, 'DELETE');
    assert.equal(close?.headers.get('cst'), 'cst-2');
  });

  it('builds streaming credentials without putting them on the public session', async () => {
    const { fetchImpl, calls } = install((path, init) => {
      if (path === '/session' && init?.method === 'POST') {
        return {
          body: {
            ...loginBody,
            oauthToken: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 60, token_type: 'Bearer' }
          }
        };
      }
      if (path === '/session' && init?.method === 'GET') {
        return { body: { currentAccountId: 'ACCT1' }, headers: { CST: 'stream-cst', 'X-SECURITY-TOKEN': 'stream-xst' } };
      }
      return { status: 500, body: { errorCode: 'unexpected' } };
    });
    const client = new IgClient(testConfig({ sessionVersion: 3 }), { fetch: fetchImpl });
    const credentials = await client.getStreamingCredentials();
    assert.equal(credentials.password, 'CST-stream-cst|XST-stream-xst');
    assert.equal(credentials.accountId, 'ACCT1');
    assert.equal(calls.some((call) => call.url.searchParams.get('fetchSessionTokens') === 'true'), true);
    assert.equal(JSON.stringify(client.publicSession()).includes('stream-cst'), false);
  });

  it('does not include the password when login fails', async () => {
    const { fetchImpl } = install(() => ({ status: 401, body: { errorCode: 'error.security.invalid-details' } }));
    const client = new IgClient(testConfig(), { fetch: fetchImpl });
    await assert.rejects(client.login(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes('super-secret-password'), false);
      assert.equal(error.message.includes('test-api-key'), false);
      return true;
    });
  });
});
