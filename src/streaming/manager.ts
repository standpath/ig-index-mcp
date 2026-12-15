import type { IgClient } from '../ig/client.js';
import { fieldsOf } from './lightstreamer.js';
import type { FieldUpdate, LightstreamerFactory, LsClient, LsSubscription } from './types.js';

export const MAX_SUBSCRIPTIONS = 40;
const EVENT_LIMIT = 200;

export type StreamKind = 'price' | 'chart' | 'account' | 'trades';

export interface StreamEvent {
  seq: number;
  at: string;
  item: string;
  snapshot: boolean;
  fields: Record<string, unknown>;
}

export interface StreamSubscriptionView {
  id: string;
  kind: StreamKind;
  mode: 'MERGE' | 'DISTINCT';
  items: string[];
  fields: string[];
  active: boolean;
  error?: string;
  latest: Record<string, Record<string, unknown>>;
  cursor: number;
}

export interface StreamStatus {
  transportStatus: string;
  connected: boolean;
  endpoint: string | null;
  accountId: string | null;
  subscriptionCount: number;
  subscriptionLimit: number;
  subscriptions: Array<Omit<StreamSubscriptionView, 'latest'>>;
}

interface BufferedSubscription extends StreamSubscriptionView {
  handle: LsSubscription;
  events: StreamEvent[];
}

export type FactorySource = LightstreamerFactory | (() => Promise<LightstreamerFactory>);

const PRICE_FIELDS_TIER1 = [
  'MID_OPEN',
  'HIGH',
  'LOW',
  'BIDQUOTEID',
  'ASKQUOTEID',
  'BIDPRICE1',
  'ASKPRICE1',
  'BIDSIZE1',
  'ASKSIZE1',
  'CURRENCY0',
  'TIMESTAMP',
  'DLG_FLAG',
  'NET_CHG',
  'NET_CHG_PCT',
  'DELAY'
];

const PRICE_LADDER = [2, 3, 4, 5].flatMap((tier) => [
  `BIDPRICE${tier}`,
  `ASKPRICE${tier}`,
  `BIDSIZE${tier}`,
  `ASKSIZE${tier}`
]);

export const CHART_CANDLE_FIELDS = [
  'UTM',
  'OFR_OPEN',
  'OFR_HIGH',
  'OFR_LOW',
  'OFR_CLOSE',
  'BID_OPEN',
  'BID_HIGH',
  'BID_LOW',
  'BID_CLOSE',
  'LTP_OPEN',
  'LTP_HIGH',
  'LTP_LOW',
  'LTP_CLOSE',
  'CONS_END',
  'CONS_TICK_COUNT',
  'DAY_OPEN_MID',
  'DAY_HIGH',
  'DAY_LOW',
  'DAY_NET_CHG_MID',
  'DAY_PERC_CHG_MID',
  'LTV',
  'TTV'
];

export const CHART_TICK_FIELDS = [
  'BID',
  'OFR',
  'LTP',
  'LTV',
  'TTV',
  'UTM',
  'DAY_OPEN_MID',
  'DAY_NET_CHG_MID',
  'DAY_PERC_CHG_MID',
  'DAY_HIGH',
  'DAY_LOW'
];

export const ACCOUNT_FIELDS = [
  'PNL',
  'DEPOSIT',
  'AVAILABLE_CASH',
  'FUNDS',
  'MARGIN',
  'AVAILABLE_TO_DEAL',
  'EQUITY',
  'EQUITY_USED',
  'PNL_LR',
  'PNL_NLR',
  'MARGIN_LR',
  'MARGIN_NLR'
];

export const TRADE_FIELDS = ['CONFIRMS', 'OPU', 'WOU'];

export function priceFields(depth: 1 | 5): string[] {
  return depth === 5 ? [...PRICE_FIELDS_TIER1, ...PRICE_LADDER] : [...PRICE_FIELDS_TIER1];
}

/**
 * One Lightstreamer connection (IG's terms forbid extra connections) with an
 * in-process buffer. Tools read the buffer; they do not block on the socket.
 * Resource URIs are notified when a value changes.
 */
export class StreamManager {
  private factory: LightstreamerFactory | undefined;
  private client: LsClient | undefined;
  private readonly subs = new Map<string, BufferedSubscription>();
  private transportStatus = 'DISCONNECTED';
  private endpoint: string | null = null;
  private accountId: string | null = null;
  private readonly listeners = new Set<(uris: string[]) => void>();

  constructor(
    private readonly ig: IgClient,
    private readonly factorySource: FactorySource
  ) {}

  onUpdate(listener: (uris: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(): StreamStatus {
    return {
      transportStatus: this.transportStatus,
      connected: this.transportStatus.startsWith('CONNECTED'),
      endpoint: this.endpoint,
      accountId: this.accountId,
      subscriptionCount: this.subs.size,
      subscriptionLimit: MAX_SUBSCRIPTIONS,
      subscriptions: [...this.subs.values()].map((sub) => this.summary(sub))
    };
  }

  list(): StreamSubscriptionView[] {
    return [...this.subs.values()].map((sub) => this.view(sub));
  }

  snapshot(id?: string): StreamSubscriptionView | StreamSubscriptionView[] | undefined {
    if (id === undefined) return this.list();
    const sub = this.subs.get(id);
    return sub ? this.view(sub) : undefined;
  }

  updates(id: string, since = 0): { subscriptionId: string; cursor: number; dropped: boolean; updates: StreamEvent[] } {
    const sub = this.subs.get(id);
    if (!sub) throw new Error(`No stream subscription "${id}". Call ig_stream_status to list ids.`);
    const oldest = sub.events[0]?.seq;
    const dropped = oldest !== undefined && oldest > since + 1;
    return {
      subscriptionId: id,
      cursor: sub.cursor,
      dropped,
      updates: sub.events.filter((event) => event.seq > since)
    };
  }

  async connect(): Promise<StreamStatus> {
    const credentials = await this.ig.getStreamingCredentials();
    const factory = await this.resolveFactory();
    if (!this.client) {
      const client = factory.createClient(credentials.endpoint);
      client.addListener({
        onStatusChange: (status) => {
          this.transportStatus = status;
        }
      });
      this.client = client;
    }
    this.endpoint = credentials.endpoint;
    this.accountId = credentials.accountId;
    this.client.connectionDetails.setUser(credentials.accountId);
    this.client.connectionDetails.setPassword(credentials.password);
    this.client.connect();
    return this.status();
  }

  disconnect(): StreamStatus {
    for (const sub of [...this.subs.values()]) this.remove(sub);
    this.client?.disconnect();
    this.client = undefined;
    this.transportStatus = 'DISCONNECTED';
    return this.status();
  }

  async subscribePrices(epic: string, depth: 1 | 5): Promise<StreamSubscriptionView> {
    const accountId = await this.requireAccount();
    return this.add({
      id: `price.${epic}`,
      kind: 'price',
      mode: 'MERGE',
      items: [`PRICE:${accountId}:${epic}`],
      fields: priceFields(depth),
      dataAdapter: 'Pricing',
      frequency: '1'
    });
  }

  async subscribeChart(epic: string, scale: 'SECOND' | '1MINUTE' | '5MINUTE' | 'HOUR' | 'TICK'): Promise<StreamSubscriptionView> {
    const tick = scale === 'TICK';
    return this.add({
      id: `chart.${epic}.${scale}`,
      kind: 'chart',
      mode: tick ? 'DISTINCT' : 'MERGE',
      items: [`CHART:${epic}:${scale}`],
      fields: tick ? [...CHART_TICK_FIELDS] : [...CHART_CANDLE_FIELDS],
      frequency: tick ? 'unlimited' : '1'
    });
  }

  async subscribeAccount(): Promise<StreamSubscriptionView> {
    const accountId = await this.requireAccount();
    return this.add({
      id: 'account',
      kind: 'account',
      mode: 'MERGE',
      items: [`ACCOUNT:${accountId}`],
      fields: [...ACCOUNT_FIELDS],
      frequency: '1'
    });
  }

  async subscribeTrades(): Promise<StreamSubscriptionView> {
    const accountId = await this.requireAccount();
    return this.add({
      id: 'trades',
      kind: 'trades',
      mode: 'DISTINCT',
      items: [`TRADE:${accountId}`],
      fields: [...TRADE_FIELDS],
      frequency: 'unlimited'
    });
  }

  unsubscribe(id: string): StreamStatus {
    const sub = this.subs.get(id);
    if (!sub) throw new Error(`No stream subscription "${id}".`);
    this.remove(sub);
    return this.status();
  }

  private async requireAccount(): Promise<string> {
    await this.ensureClient();
    if (!this.accountId) throw new Error('Streaming is not connected to an IG account.');
    return this.accountId;
  }

  private async ensureClient(): Promise<LsClient> {
    if (!this.client) await this.connect();
    if (!this.client) throw new Error('Lightstreamer client was not created.');
    return this.client;
  }

  private async resolveFactory(): Promise<LightstreamerFactory> {
    if (this.factory) return this.factory;
    this.factory = typeof this.factorySource === 'function' ? await this.factorySource() : this.factorySource;
    return this.factory;
  }

  private async add(spec: {
    id: string;
    kind: StreamKind;
    mode: 'MERGE' | 'DISTINCT';
    items: string[];
    fields: string[];
    dataAdapter?: string;
    frequency: string;
  }): Promise<StreamSubscriptionView> {
    const client = await this.ensureClient();
    const factory = await this.resolveFactory();
    const existing = this.subs.get(spec.id);
    if (existing) this.remove(existing);
    if (this.subs.size >= MAX_SUBSCRIPTIONS) {
      throw new Error(
        `IG allows ${MAX_SUBSCRIPTIONS} Lightstreamer subscriptions on one connection. Unsubscribe one before adding another. A second connection breaches IG's terms.`
      );
    }
    const handle = factory.createSubscription(spec.mode, spec.items, spec.fields);
    if (spec.dataAdapter) handle.setDataAdapter?.(spec.dataAdapter);
    handle.setRequestedSnapshot?.('yes');
    handle.setRequestedMaxFrequency?.(spec.frequency);
    const record: BufferedSubscription = {
      id: spec.id,
      kind: spec.kind,
      mode: spec.mode,
      items: spec.items,
      fields: spec.fields,
      active: false,
      latest: {},
      cursor: 0,
      handle,
      events: []
    };
    handle.addListener({
      onSubscription: () => {
        record.active = true;
        record.error = undefined;
      },
      onUnsubscription: () => {
        record.active = false;
      },
      onSubscriptionError: (code, message) => {
        record.active = false;
        record.error = `${code} ${message}`;
      },
      onItemUpdate: (update) => this.ingest(record, update)
    });
    this.subs.set(spec.id, record);
    client.subscribe(handle);
    return this.view(record);
  }

  private ingest(record: BufferedSubscription, update: FieldUpdate): void {
    const item = update.getItemName();
    const changed = fieldsOf(update, !update.isSnapshot());
    const previous = record.latest[item] ?? {};
    record.latest[item] = update.isSnapshot() ? fieldsOf(update, false) : { ...previous, ...changed };
    record.cursor += 1;
    record.events.push({
      seq: record.cursor,
      at: new Date().toISOString(),
      item,
      snapshot: update.isSnapshot(),
      fields: changed
    });
    if (record.events.length > EVENT_LIMIT) record.events.shift();
    this.emit(record.id);
  }

  private remove(record: BufferedSubscription): void {
    this.subs.delete(record.id);
    try {
      this.client?.unsubscribe(record.handle);
    } catch {
      record.active = false;
    }
  }

  private emit(id: string): void {
    const uris = ['ig://stream/snapshot', `ig://stream/sub/${encodeURIComponent(id)}`];
    for (const listener of this.listeners) {
      try {
        listener(uris);
      } catch {
        // A disconnected MCP session must not break the stream buffer.
      }
    }
  }

  private summary(sub: BufferedSubscription): Omit<StreamSubscriptionView, 'latest'> {
    return {
      id: sub.id,
      kind: sub.kind,
      mode: sub.mode,
      items: sub.items,
      fields: sub.fields,
      active: sub.active,
      cursor: sub.cursor,
      ...(sub.error ? { error: sub.error } : {})
    };
  }

  private view(sub: BufferedSubscription): StreamSubscriptionView {
    return { ...this.summary(sub), latest: sub.latest };
  }
}
