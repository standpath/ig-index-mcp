import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { StreamManager } from '../../streaming/manager.js';
import { ok } from '../result.js';

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const STREAM_HELP =
  'Subscriptions are buffered in this process. This call returns immediately with the subscription id. Read the latest values with ig_stream_snapshot or the resource ig://stream/sub/{id}. Read ticks since a cursor with ig_stream_updates. IG allows 40 subscriptions on one Lightstreamer connection; do not open a second connection.';

/**
 * Streaming tools. They do not place trades. Trade confirms arrive on the TRADE subscription.
 */
export function registerStreamTools(server: McpServer, streams: StreamManager): void {
  server.registerTool(
    'ig_stream_connect',
    {
      title: 'Connect IG streaming',
      description:
        'Open the single Lightstreamer connection using the endpoint and CST tokens from the REST session. v3 OAuth sessions fetch CST via GET /session?fetchSessionTokens=true. Call again after a token expiry to refresh the Lightstreamer password. Does not place a trade.',
      annotations: WRITE
    },
    async () => ok(() => streams.connect())
  );

  server.registerTool(
    'ig_stream_disconnect',
    {
      title: 'Disconnect IG streaming',
      description: 'Unsubscribe everything and close the Lightstreamer connection.',
      annotations: WRITE
    },
    async () => ok(async () => streams.disconnect())
  );

  server.registerTool(
    'ig_stream_status',
    {
      title: 'IG stream status',
      description: 'Connection status and the list of subscription ids. Does not include session tokens.',
      annotations: READ
    },
    async () => ok(async () => streams.status())
  );

  server.registerTool(
    'ig_stream_subscribe_prices',
    {
      title: 'Subscribe to live prices',
      description: `${STREAM_HELP} PRICE:{account}:{epic} on the Pricing adapter (MERGE). Tier-1 bid/ask plus quote ids for QUOTE orders. depth 5 adds ladder tiers 2–5. The deprecated MARKET subscription is not used.`,
      inputSchema: z.object({
        epic: z.string().min(1),
        depth: z.union([z.literal(1), z.literal(5)]).optional().describe('Ladder depth. Defaults to 1.')
      }),
      annotations: WRITE
    },
    async ({ epic, depth }) => ok(() => streams.subscribePrices(epic, depth ?? 1))
  );

  server.registerTool(
    'ig_stream_subscribe_chart',
    {
      title: 'Subscribe to chart candles or ticks',
      description: `${STREAM_HELP} CHART:{epic}:{scale}. Scales are SECOND, 1MINUTE, 5MINUTE, HOUR (MERGE candles) or TICK (DISTINCT). These scale names differ from historical price resolutions (MINUTE, HOUR, DAY).`,
      inputSchema: z.object({
        epic: z.string().min(1),
        scale: z.enum(['SECOND', '1MINUTE', '5MINUTE', 'HOUR', 'TICK'])
      }),
      annotations: WRITE
    },
    async ({ epic, scale }) => ok(() => streams.subscribeChart(epic, scale))
  );

  server.registerTool(
    'ig_stream_subscribe_account',
    {
      title: 'Subscribe to account balance',
      description: `${STREAM_HELP} ACCOUNT:{accountId} (MERGE): funds, margin, equity, available to deal, and P&L.`,
      annotations: WRITE
    },
    async () => ok(() => streams.subscribeAccount())
  );

  server.registerTool(
    'ig_stream_subscribe_trades',
    {
      title: 'Subscribe to trade confirms and position updates',
      description: `${STREAM_HELP} TRADE:{accountId} (DISTINCT) fields CONFIRMS, OPU (open position updates), and WOU (working order updates). JSON payloads are parsed in the snapshot.`,
      annotations: WRITE
    },
    async () => ok(() => streams.subscribeTrades())
  );

  server.registerTool(
    'ig_stream_unsubscribe',
    {
      title: 'Unsubscribe from one stream',
      description: 'Remove one subscription by the id returned when it was created, for example price.IX.D.FTSE.DAILY.IP, account, or trades.',
      inputSchema: z.object({
        subscriptionId: z.string().min(1)
      }),
      annotations: WRITE
    },
    async ({ subscriptionId }) => ok(async () => streams.unsubscribe(subscriptionId))
  );

  server.registerTool(
    'ig_stream_snapshot',
    {
      title: 'Read the latest streamed values',
      description:
        'Latest merged values for one subscription, or for every subscription when subscriptionId is omitted. Does not clear the buffer. Prefer this over waiting on the socket.',
      inputSchema: z.object({
        subscriptionId: z.string().min(1).optional()
      }),
      annotations: READ
    },
    async ({ subscriptionId }) =>
      ok(async () => {
        const snap = streams.snapshot(subscriptionId);
        if (subscriptionId && snap === undefined) {
          throw new Error(`No stream subscription "${subscriptionId}".`);
        }
        return snap;
      })
  );

  server.registerTool(
    'ig_stream_updates',
    {
      title: 'Read buffered stream events',
      description:
        'Events with seq greater than sinceSeq (default 0). The buffer keeps the last 200 events per subscription. dropped is true when sinceSeq is older than the buffer. Pass the returned cursor as the next sinceSeq.',
      inputSchema: z.object({
        subscriptionId: z.string().min(1),
        sinceSeq: z.number().int().min(0).optional()
      }),
      annotations: READ
    },
    async ({ subscriptionId, sinceSeq }) => ok(async () => streams.updates(subscriptionId, sinceSeq ?? 0))
  );
}
