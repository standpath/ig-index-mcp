import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IgClient } from '../src/ig/client.js';
import { StreamManager } from '../src/streaming/manager.js';
import type { FieldUpdate, LightstreamerFactory, LsClient, LsSubscription, LsSubscriptionListener } from '../src/streaming/types.js';
import { igPath, testConfig } from './helpers.js';

class FakeSubscription implements LsSubscription {
  readonly listeners: LsSubscriptionListener[] = [];
  adapter?: string;
  snapshot?: string;
  frequency?: string;

  constructor(
    readonly mode: string,
    readonly items: string[],
    readonly fields: string[]
  ) {}

  addListener(listener: LsSubscriptionListener): void {
    this.listeners.push(listener);
  }

  setDataAdapter(name: string): void {
    this.adapter = name;
  }

  setRequestedSnapshot(snapshot: 'yes' | 'no'): void {
    this.snapshot = snapshot;
  }

  setRequestedMaxFrequency(frequency: string): void {
    this.frequency = frequency;
  }

  emit(update: FieldUpdate): void {
    for (const listener of this.listeners) listener.onItemUpdate?.(update);
  }
}

class FakeClient implements LsClient {
  status = 'DISCONNECTED';
  readonly subscriptions: FakeSubscription[] = [];
  readonly connectionDetails = {
    user: '',
    password: '',
    setUser: (user: string) => {
      this.connectionDetails.user = user;
    },
    setPassword: (password: string) => {
      this.connectionDetails.password = password;
    }
  };

  constructor(readonly endpoint: string) {}

  private readonly listeners: Array<{ onStatusChange?: (status: string) => void }> = [];

  addListener(listener: { onStatusChange?: (status: string) => void }): void {
    this.listeners.push(listener);
  }

  connect(): void {
    this.status = 'CONNECTED:WS-STREAMING';
    for (const listener of this.listeners) listener.onStatusChange?.(this.status);
  }

  disconnect(): void {
    this.status = 'DISCONNECTED';
    for (const listener of this.listeners) listener.onStatusChange?.(this.status);
  }

  subscribe(subscription: LsSubscription): void {
    const sub = subscription as FakeSubscription;
    this.subscriptions.push(sub);
    for (const listener of sub.listeners) listener.onSubscription?.();
  }

  unsubscribe(subscription: LsSubscription): void {
    const sub = subscription as FakeSubscription;
    const index = this.subscriptions.indexOf(sub);
    if (index >= 0) this.subscriptions.splice(index, 1);
    for (const listener of sub.listeners) listener.onUnsubscription?.();
  }
}

function update(item: string, fields: Record<string, string>, snapshot = false): FieldUpdate {
  return {
    getItemName: () => item,
    isSnapshot: () => snapshot,
    forEachField: (callback) => {
      for (const [name, value] of Object.entries(fields)) callback(name, 0, value);
    },
    forEachChangedField: (callback) => {
      for (const [name, value] of Object.entries(fields)) callback(name, 0, value);
    }
  };
}

function harness() {
  const created: FakeClient[] = [];
  const factory: LightstreamerFactory = {
    createClient(endpoint) {
      const client = new FakeClient(endpoint);
      created.push(client);
      return client;
    },
    createSubscription(mode, items, fields) {
      return new FakeSubscription(mode, items, fields);
    }
  };
  const { fetchImpl } = installLogin();
  const ig = new IgClient(testConfig(), { fetch: fetchImpl });
  const streams = new StreamManager(ig, factory);
  return { streams, created };
}

function installLogin() {
  return {
    fetchImpl: (async (input: string | URL, init?: RequestInit) => {
      const path = igPath(new URL(String(input)));
      const method = init?.method ?? 'GET';
      if (path === '/session' && method === 'POST') {
        return new Response(
          JSON.stringify({
            currentAccountId: 'ACCT1',
            lightstreamerEndpoint: 'https://demo-apd.marketdatasystems.com'
          }),
          { status: 200, headers: { CST: 'cst-token', 'X-SECURITY-TOKEN': 'xst-token' } }
        );
      }
      return new Response(JSON.stringify({ errorCode: 'unexpected' }), { status: 500 });
    }) as typeof fetch
  };
}

describe('StreamManager', () => {
  it('buffers price ticks, parses trade JSON, and stays within one connection', async () => {
    const { streams, created } = harness();
    const notified: string[][] = [];
    streams.onUpdate((uris) => notified.push(uris));
    const price = await streams.subscribePrices('IX.D.FTSE.DAILY.IP', 1);
    assert.equal(price.id, 'price.IX.D.FTSE.DAILY.IP');
    const client = created[0];
    assert.ok(client);
    assert.equal(client.connectionDetails.user, 'ACCT1');
    assert.equal(client.connectionDetails.password, 'CST-cst-token|XST-xst-token');
    assert.equal(JSON.stringify(streams.status()).includes('cst-token'), false);
    const subscription = client.subscriptions[0];
    assert.ok(subscription);
    assert.equal(subscription.adapter, 'Pricing');
    assert.equal(subscription.mode, 'MERGE');
    assert.deepEqual(subscription.items, ['PRICE:ACCT1:IX.D.FTSE.DAILY.IP']);
    subscription.emit(update('PRICE:ACCT1:IX.D.FTSE.DAILY.IP', { BIDPRICE1: '8000.2', ASKPRICE1: '8001.4' }, true));
    const snap = streams.snapshot(price.id);
    assert.ok(snap && !Array.isArray(snap));
    assert.equal(snap.latest['PRICE:ACCT1:IX.D.FTSE.DAILY.IP']?.BIDPRICE1, '8000.2');
    const page = streams.updates(price.id, 0);
    assert.equal(page.updates.length, 1);
    assert.equal(page.cursor, 1);
    assert.equal(notified.at(-1)?.[0], 'ig://stream/snapshot');

    await streams.subscribeTrades();
    const trade = client.subscriptions.at(-1) as FakeSubscription;
    trade.emit(
      update('TRADE:ACCT1', {
        CONFIRMS: JSON.stringify({ dealId: 'D1', dealStatus: 'ACCEPTED' })
      })
    );
    const tradeSnap = streams.snapshot('trades');
    assert.ok(tradeSnap && !Array.isArray(tradeSnap));
    assert.deepEqual(tradeSnap.latest['TRADE:ACCT1']?.CONFIRMS, { dealId: 'D1', dealStatus: 'ACCEPTED' });
    assert.equal(created.length, 1);
  });

  it('replaces a subscription id and enforces the 40 subscription cap', async () => {
    const { streams, created } = harness();
    for (let index = 0; index < 40; index += 1) {
      await streams.subscribePrices(`EPIC.${index}`, 1);
    }
    await assert.rejects(() => streams.subscribeAccount(), /40/);
    await streams.subscribePrices('EPIC.0', 5);
    const client = created[0];
    assert.ok(client);
    assert.equal(client.subscriptions.length, 40);
    const replaced = client.subscriptions.find((sub) => sub.items[0] === 'PRICE:ACCT1:EPIC.0');
    assert.ok(replaced?.fields.includes('BIDPRICE5'));
    streams.unsubscribe('price.EPIC.0');
    assert.equal(streams.status().subscriptionCount, 39);
  });
});
