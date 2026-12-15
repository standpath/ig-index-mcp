import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { IgClient } from '../../ig/client.js';
import { summarizeDealingRules } from '../../ig/dealing-rules.js';
import { ok } from '../result.js';

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const REMOVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

const epic = z.string().min(1).describe('IG epic, such as IX.D.FTSE.DAILY.IP or CS.D.EURUSD.CFD.IP.');
const marketId = z.string().min(1).describe('Market id from instrument.marketId, not the epic.');

const PRICE_RESOLUTIONS = [
  'SECOND',
  'MINUTE',
  'MINUTE_2',
  'MINUTE_3',
  'MINUTE_5',
  'MINUTE_10',
  'MINUTE_15',
  'MINUTE_30',
  'HOUR',
  'HOUR_2',
  'HOUR_3',
  'HOUR_4',
  'DAY',
  'WEEK',
  'MONTH'
] as const;

/**
 * Read and non-order write tools. Watchlist edits and account switching stay
 * available when IG_READ_ONLY disables dealing.
 */
export function registerReadTools(server: McpServer, client: IgClient): void {
  server.registerTool(
    'ig_session_status',
    {
      title: 'IG session status',
      description:
        'Show whether credentials are configured, whether a session is active, the environment (demo or live), the active account, and whether trading tools are enabled. Does not return API keys, passwords, or session tokens.',
      annotations: READ
    },
    async () => ok(async () => client.publicSession())
  );

  server.registerTool(
    'ig_login',
    {
      title: 'Log in to IG',
      description:
        'Create an IG REST session with IG_API_KEY, IG_USERNAME, and IG_PASSWORD. Uses v2 CST tokens unless IG_SESSION_VERSION=3 (OAuth). If IG_ACCOUNT_ID is set, the session switches to that account. Other tools log in automatically, so call this only to refresh or inspect the session. The result never includes tokens or the password.',
      annotations: WRITE
    },
    async () => ok(() => client.login())
  );

  server.registerTool(
    'ig_logout',
    {
      title: 'Log out of IG',
      description: 'DELETE /session and drop the in-memory session. Streaming is not disconnected; call ig_stream_disconnect as well if a stream is open.',
      annotations: WRITE
    },
    async () => ok(() => client.logout())
  );

  server.registerTool(
    'ig_switch_account',
    {
      title: 'Switch IG account',
      description:
        'PUT /session to make another account on the same login the active account. Use ig_list_accounts to find account ids. This does not place a trade. defaultAccount true also changes the preferred account for later logins.',
      inputSchema: z.object({
        accountId: z.string().min(1).describe('Account id to activate.'),
        defaultAccount: z.boolean().optional().describe('Also set this account as the default. Defaults to false.')
      }),
      annotations: WRITE
    },
    async ({ accountId, defaultAccount }) => ok(() => client.switchAccount(accountId, defaultAccount ?? false))
  );

  server.registerTool(
    'ig_list_accounts',
    {
      title: 'List IG accounts',
      description: 'GET /accounts. Balances, account type (SPREADBET or CFD), and status for every account on the login.',
      annotations: READ
    },
    async () => ok(() => client.listAccounts())
  );

  server.registerTool(
    'ig_get_preferences',
    {
      title: 'Get account preferences',
      description: 'GET /accounts/preferences. Includes whether trailing stops are enabled for the account.',
      annotations: READ
    },
    async () => ok(() => client.getPreferences())
  );

  server.registerTool(
    'ig_set_trailing_stops',
    {
      title: 'Set trailing-stop preference',
      description:
        'PUT /accounts/preferences. Turns the account-level trailing stop preference on or off. This does not amend an open position. Not available as a dealing call; it remains enabled when IG_READ_ONLY is set.',
      inputSchema: z.object({
        enabled: z.boolean().describe('True to allow trailing stops on this account.')
      }),
      annotations: WRITE
    },
    async ({ enabled }) => ok(() => client.updatePreferences(enabled))
  );

  server.registerTool(
    'ig_get_api_allowances',
    {
      title: 'Get API rate-limit allowances',
      description:
        'GET /operations/application. Shows this API key’s per-minute allowances and status. Published defaults are about 30 non-trading requests per minute per account, 60 per API key, 100 trading requests per minute on live (demo is lower), and 10,000 historical price points per week. This server also paces itself below those defaults.',
      annotations: READ
    },
    async () => ok(() => client.getApplications())
  );

  server.registerTool(
    'ig_search_markets',
    {
      title: 'Search IG markets',
      description:
        'GET /markets?searchTerm (v1). Free-text search for epics. Use the epic from the result with ig_get_market, prices, and orders. Search is not a trade.',
      inputSchema: z.object({
        searchTerm: z.string().min(1).describe('Name or ticker fragment, such as FTSE, EURUSD, or Gold.')
      }),
      annotations: READ
    },
    async ({ searchTerm }) => ok(() => client.searchMarkets(searchTerm))
  );

  server.registerTool(
    'ig_get_markets',
    {
      title: 'Get several IG markets',
      description:
        'GET /markets?epics (v2), up to 50 epics. filter ALL includes dealing rules and snapshots; SNAPSHOT_ONLY is smaller and faster.',
      inputSchema: z.object({
        epics: z.array(epic).min(1).max(50),
        filter: z.enum(['ALL', 'SNAPSHOT_ONLY']).optional()
      }),
      annotations: READ
    },
    async ({ epics, filter }) => ok(() => client.getMarkets(epics, filter ?? 'ALL'))
  );

  server.registerTool(
    'ig_get_market',
    {
      title: 'Get IG market details',
      description:
        'GET /markets/{epic} version 3. Returns the instrument, dealing rules (minimum size, minimum normal stop, minimum guaranteed-stop distance), and the snapshot bid/offer. Also returns a dealingRulesSummary so minimum distances are easy to see. Call this before any order.',
      inputSchema: z.object({ epic }),
      annotations: READ
    },
    async ({ epic: marketEpic }) =>
      ok(async () => {
        const market = await client.getMarket(marketEpic);
        return { dealingRulesSummary: summarizeDealingRules(market), market };
      })
  );

  server.registerTool(
    'ig_get_dealing_rules',
    {
      title: 'Get minimum stop and size rules',
      description:
        'Dealing rules for one epic, including minDealSize, minNormalStopOrLimitDistance, and minControlledRiskStopDistance. Distances use the unit IG returns (POINTS or PERCENTAGE). A normal stop must be at least minNormalStopOrLimitDistance. A guaranteed stop must be at least minControlledRiskStopDistance, which is wider. IG rejects orders inside those distances. This does not place a trade.',
      inputSchema: z.object({ epic }),
      annotations: READ
    },
    async ({ epic: marketEpic }) => ok(() => client.getDealingRules(marketEpic))
  );

  server.registerTool(
    'ig_list_categories',
    {
      title: 'List market categories',
      description: 'GET /categories. Top-level instrument categories enabled for the account.',
      annotations: READ
    },
    async () => ok(() => client.listCategories())
  );

  server.registerTool(
    'ig_list_category_instruments',
    {
      title: 'List instruments in a category',
      description: 'GET /categories/{categoryId}/instruments. Epics, names, and a bid/offer snapshot for one category.',
      inputSchema: z.object({
        categoryId: z.string().min(1).describe('Category id from ig_list_categories.')
      }),
      annotations: READ
    },
    async ({ categoryId }) => ok(() => client.listCategoryInstruments(categoryId))
  );

  server.registerTool(
    'ig_browse_market_navigation',
    {
      title: 'Browse the market hierarchy',
      description:
        'GET /marketnavigation or /marketnavigation/{nodeId}. IG’s market tree. Omit nodeId for the root. Nodes contain child nodes and markets with epics.',
      inputSchema: z.object({
        nodeId: z.string().min(1).optional().describe('Node id from a previous navigation response. Omit for the root.')
      }),
      annotations: READ
    },
    async ({ nodeId }) => ok(() => client.browseNavigation(nodeId))
  );

  server.registerTool(
    'ig_get_historical_prices',
    {
      title: 'Get historical prices',
      description:
        'GET /prices/{epic} version 3. One page of OHLC prices. Each returned point counts toward the account’s weekly historical-data allowance (published default 10,000). Defaults to 10 minute bars. Resolutions here are MINUTE, HOUR, DAY, and so on — chart streaming uses different scale names such as 1MINUTE. from/to use yyyy-MM-dd\'T\'HH:mm:ss.',
      inputSchema: z.object({
        epic,
        resolution: z.enum(PRICE_RESOLUTIONS).optional().describe('Bar size. Defaults to MINUTE.'),
        from: z.string().optional().describe("Range start, yyyy-MM-dd'T'HH:mm:ss."),
        to: z.string().optional().describe("Range end, yyyy-MM-dd'T'HH:mm:ss."),
        max: z.number().int().min(1).max(100).optional().describe('Maximum points. Defaults to 10. Keep this small to spare the weekly allowance.'),
        pageSize: z.number().int().min(1).max(100).optional().describe('Page size. Defaults to 20.'),
        pageNumber: z.number().int().min(1).optional().describe('Page number, starting at 1.')
      }),
      annotations: READ
    },
    async ({ epic: marketEpic, resolution, from, to, max, pageSize, pageNumber }) =>
      ok(() =>
        client.getPrices(marketEpic, {
          resolution: resolution ?? 'MINUTE',
          from,
          to,
          max: max ?? 10,
          pageSize: pageSize ?? 20,
          pageNumber: pageNumber ?? 1
        })
      )
  );

  server.registerTool(
    'ig_list_positions',
    {
      title: 'List open positions',
      description: 'GET /positions version 2. Open OTC positions for the active account, with market snapshots. Read-only.',
      annotations: READ
    },
    async () => ok(() => client.listPositions())
  );

  server.registerTool(
    'ig_get_position',
    {
      title: 'Get one open position',
      description: 'GET /positions/{dealId} version 2. One open position by deal id.',
      inputSchema: z.object({
        dealId: z.string().min(1).describe('Deal id of an open position.')
      }),
      annotations: READ
    },
    async ({ dealId }) => ok(() => client.getPosition(dealId))
  );

  server.registerTool(
    'ig_list_working_orders',
    {
      title: 'List working orders',
      description: 'GET /workingorders version 2. Resting LIMIT and STOP orders that have not filled. Read-only.',
      annotations: READ
    },
    async () => ok(() => client.listWorkingOrders())
  );

  server.registerTool(
    'ig_get_deal_confirmation',
    {
      title: 'Get deal confirmation',
      description:
        'GET /confirms/{dealReference}. Whether a deal was ACCEPTED or REJECTED, the fill level, and the reason. Dealing tools poll this automatically unless waitForConfirmation is false. A confirmation is not always ready in the first second.',
      inputSchema: z.object({
        dealReference: z.string().min(1).describe('dealReference returned when the order was submitted.')
      }),
      annotations: READ
    },
    async ({ dealReference }) => ok(() => client.getConfirmation(dealReference))
  );

  server.registerTool(
    'ig_get_activity_history',
    {
      title: 'Get account activity',
      description:
        'GET /history/activity version 3. Orders, amendments, and deletes over a date range. from/to use yyyy-MM-dd\'T\'HH:mm:ss. pageSize is 10 to 500 (IG’s v3 minimum is 10). detailed true adds nested actions. filter is an optional FIQL expression. The response metadata.paging.next points at the next page; this tool returns one page.',
      inputSchema: z.object({
        from: z.string().optional(),
        to: z.string().optional(),
        detailed: z.boolean().optional(),
        dealId: z.string().optional(),
        filter: z.string().optional().describe('FIQL filter, for example status==ACCEPTED.'),
        pageSize: z.number().int().min(10).max(500).optional()
      }),
      annotations: READ
    },
    async (query) => ok(() => client.getActivity({ ...query, pageSize: query.pageSize ?? 20 }))
  );

  server.registerTool(
    'ig_get_transaction_history',
    {
      title: 'Get cash transactions',
      description:
        'GET /history/transactions version 2. Realised profit and loss, funding, deposits, and withdrawals. type is ALL, ALL_DEAL, DEPOSIT, or WITHDRAWAL. from/to use yyyy-MM-dd\'T\'HH:mm:ss. Returns one page.',
      inputSchema: z.object({
        type: z.enum(['ALL', 'ALL_DEAL', 'DEPOSIT', 'WITHDRAWAL']).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        pageSize: z.number().int().min(1).max(500).optional(),
        pageNumber: z.number().int().min(1).optional(),
        maxSpanSeconds: z.number().int().min(1).optional().describe('Used when from/to are omitted. Limits how far back IG looks.')
      }),
      annotations: READ
    },
    async (query) =>
      ok(() =>
        client.getTransactions({
          type: query.type ?? 'ALL',
          from: query.from,
          to: query.to,
          pageSize: query.pageSize ?? 20,
          pageNumber: query.pageNumber ?? 1,
          maxSpanSeconds: query.maxSpanSeconds
        })
      )
  );

  server.registerTool(
    'ig_get_client_sentiment',
    {
      title: 'Get client sentiment',
      description:
        'Long and short percentages of IG clients in one or more markets. Pass market ids (instrument.marketId), not epics. One id calls /clientsentiment/{marketId}; several call /clientsentiment?marketIds=.',
      inputSchema: z.object({
        marketIds: z.array(marketId).min(1).max(50)
      }),
      annotations: READ
    },
    async ({ marketIds }) => ok(() => client.getSentiment(marketIds))
  );

  server.registerTool(
    'ig_get_related_client_sentiment',
    {
      title: 'Get related-market sentiment',
      description: 'GET /clientsentiment/related/{marketId}. Client sentiment for markets IG relates to the one you name.',
      inputSchema: z.object({ marketId }),
      annotations: READ
    },
    async ({ marketId: id }) => ok(() => client.getRelatedSentiment(id))
  );

  server.registerTool(
    'ig_get_repeat_dealing_window',
    {
      title: 'Get repeat-dealing window',
      description:
        'GET /repeat-dealing-window. IG may reject a new deal on a market that was just traded. Read this before repeating an order. Optional epic filter. Read-only.',
      inputSchema: z.object({
        epic: epic.optional()
      }),
      annotations: READ
    },
    async ({ epic: marketEpic }) => ok(() => client.getRepeatDealingWindow(marketEpic))
  );

  server.registerTool(
    'ig_list_watchlists',
    {
      title: 'List watchlists',
      description: 'GET /watchlists. Watchlists on the active account, including built-in lists.',
      annotations: READ
    },
    async () => ok(() => client.listWatchlists())
  );

  server.registerTool(
    'ig_get_watchlist',
    {
      title: 'Get a watchlist',
      description: 'GET /watchlists/{watchlistId}. Markets on one watchlist, with epics and a bid/offer snapshot.',
      inputSchema: z.object({
        watchlistId: z.string().min(1)
      }),
      annotations: READ
    },
    async ({ watchlistId }) => ok(() => client.getWatchlist(watchlistId))
  );

  server.registerTool(
    'ig_create_watchlist',
    {
      title: 'Create a watchlist',
      description: 'POST /watchlists. Creates a list and optionally adds epics. Does not place a trade.',
      inputSchema: z.object({
        name: z.string().min(1).max(100),
        epics: z.array(epic).max(50).optional()
      }),
      annotations: WRITE
    },
    async ({ name, epics }) => ok(() => client.createWatchlist(name, epics))
  );

  server.registerTool(
    'ig_add_to_watchlist',
    {
      title: 'Add a market to a watchlist',
      description: 'PUT /watchlists/{watchlistId} with an epic. Does not place a trade.',
      inputSchema: z.object({
        watchlistId: z.string().min(1),
        epic
      }),
      annotations: WRITE
    },
    async ({ watchlistId, epic: marketEpic }) => ok(() => client.addToWatchlist(watchlistId, marketEpic))
  );

  server.registerTool(
    'ig_remove_from_watchlist',
    {
      title: 'Remove a market from a watchlist',
      description: 'DELETE /watchlists/{watchlistId}/{epic}. Removes the market from the list. Does not close a position.',
      inputSchema: z.object({
        watchlistId: z.string().min(1),
        epic
      }),
      annotations: REMOVE
    },
    async ({ watchlistId, epic: marketEpic }) => ok(() => client.removeFromWatchlist(watchlistId, marketEpic))
  );

  server.registerTool(
    'ig_delete_watchlist',
    {
      title: 'Delete a watchlist',
      description: 'DELETE /watchlists/{watchlistId}. Deletes the list only. Markets and positions are unchanged.',
      inputSchema: z.object({
        watchlistId: z.string().min(1)
      }),
      annotations: REMOVE
    },
    async ({ watchlistId }) => ok(() => client.deleteWatchlist(watchlistId))
  );
}
