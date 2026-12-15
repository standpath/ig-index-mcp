import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { IgClient } from '../../ig/client.js';
import { ok } from '../result.js';

export const TRADING_TOOL_NAMES = [
  'ig_open_position',
  'ig_amend_position',
  'ig_close_position',
  'ig_create_working_order',
  'ig_amend_working_order',
  'ig_delete_working_order'
] as const;

const TRADE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

const acknowledgeRisk = z
  .literal(true)
  .describe('Must be true. Confirms this call is allowed to send an order to the IG account in the current environment.');

const waitForConfirmation = z
  .boolean()
  .optional()
  .describe('When true (default), poll GET /confirms until the deal is ACCEPTED or REJECTED.');

const direction = z.enum(['BUY', 'SELL']);
const epic = z.string().min(1).describe('Instrument epic from ig_search_markets or ig_get_market.');
const expiry = z
  .string()
  .min(1)
  .describe('Instrument expiry from the market details. DFB for a daily funded bet, or a hyphen (-) for an undated CFD.');
const currencyCode = z.string().min(3).describe('Currency code from the market’s currencies, usually the default one.');
const size = z.number().positive().describe('Deal size. Must be at least minDealSize from ig_get_dealing_rules.');

const TRADE_INTRO =
  'TRADING TOOL. This sends an order to IG. It is hidden when IG_READ_ONLY=true. Call ig_get_dealing_rules first. A normal stop or limit must respect minNormalStopOrLimitDistance. A guaranteed stop must respect minControlledRiskStopDistance. Check ig_session_status so you know whether the environment is demo or live.';

function omitUndefined(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Order tools. Registered only when read-only mode is off. The client rejects them too. */
export function registerTradingTools(server: McpServer, client: IgClient): void {
  server.registerTool(
    'ig_open_position',
    {
      title: 'Open an OTC position',
      description: `${TRADE_INTRO} POST /positions/otc version 2. Opens a spread bet or CFD. forceOpen defaults to true so an opposite position is not reduced by accident. orderType MARKET uses timeInForce FILL_OR_KILL and no level. LIMIT needs a level. QUOTE needs quoteId from a PRICE stream (BIDQUOTEID or ASKQUOTEID). direction BUY opens long, SELL opens short. Returns a dealReference and, by default, the confirmation.`,
      inputSchema: z.object({
        acknowledgeRisk,
        epic,
        expiry,
        direction,
        size,
        currencyCode,
        orderType: z.enum(['MARKET', 'LIMIT', 'QUOTE']).optional().describe('Defaults to MARKET.'),
        timeInForce: z.enum(['FILL_OR_KILL', 'EXECUTE_AND_ELIMINATE']).optional().describe('Defaults to FILL_OR_KILL.'),
        level: z.number().optional().describe('Required for LIMIT. Omit for MARKET.'),
        quoteId: z.string().optional().describe('Required for QUOTE. From the PRICE stream.'),
        forceOpen: z.boolean().optional().describe('Defaults to true.'),
        guaranteedStop: z.boolean().optional().describe('Defaults to false. True requires the wider guaranteed-stop distance.'),
        stopLevel: z.number().optional().describe('Absolute stop. Use this or stopDistance, not both.'),
        stopDistance: z.number().optional().describe('Stop distance in the market’s dealing-rule points.'),
        limitLevel: z.number().optional(),
        limitDistance: z.number().optional(),
        trailingStop: z.boolean().optional(),
        trailingStopIncrement: z.number().optional().describe('Required when trailingStop is true.'),
        dealReference: z.string().optional().describe('Optional client reference for this submission.'),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, waitForConfirmation: wait, ...order }) =>
      ok(() =>
        client.openPosition(
          omitUndefined({
            epic: order.epic,
            expiry: order.expiry,
            direction: order.direction,
            size: order.size,
            currencyCode: order.currencyCode,
            orderType: order.orderType ?? 'MARKET',
            timeInForce: order.timeInForce ?? 'FILL_OR_KILL',
            level: order.level,
            quoteId: order.quoteId,
            forceOpen: order.forceOpen ?? true,
            guaranteedStop: order.guaranteedStop ?? false,
            stopLevel: order.stopLevel,
            stopDistance: order.stopDistance,
            limitLevel: order.limitLevel,
            limitDistance: order.limitDistance,
            trailingStop: order.trailingStop,
            trailingStopIncrement: order.trailingStopIncrement,
            dealReference: order.dealReference
          }),
          wait ?? true
        )
      )
  );

  server.registerTool(
    'ig_amend_position',
    {
      title: 'Amend an open position',
      description: `${TRADE_INTRO} PUT /positions/otc/{dealId} version 2. Changes the stop, limit, or trailing stop on an open position. Omitted fields are left unchanged. clearStop or clearLimit sends null to remove that level. Does not change size; close and reopen to change size.`,
      inputSchema: z.object({
        acknowledgeRisk,
        dealId: z.string().min(1),
        guaranteedStop: z.boolean().optional(),
        stopLevel: z.number().nullable().optional(),
        limitLevel: z.number().nullable().optional(),
        clearStop: z.boolean().optional().describe('Send stopLevel null to remove the stop.'),
        clearLimit: z.boolean().optional().describe('Send limitLevel null to remove the limit.'),
        trailingStop: z.boolean().optional(),
        trailingStopDistance: z.number().optional(),
        trailingStopIncrement: z.number().optional(),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, waitForConfirmation: wait, dealId, clearStop, clearLimit, ...rest }) =>
      ok(() =>
        client.amendPosition(
          dealId,
          omitUndefined({
            guaranteedStop: rest.guaranteedStop,
            stopLevel: clearStop ? null : rest.stopLevel,
            limitLevel: clearLimit ? null : rest.limitLevel,
            trailingStop: rest.trailingStop,
            trailingStopDistance: rest.trailingStopDistance,
            trailingStopIncrement: rest.trailingStopIncrement
          }),
          wait ?? true
        )
      )
  );

  server.registerTool(
    'ig_close_position',
    {
      title: 'Close an OTC position',
      description: `${TRADE_INTRO} DELETE /positions/otc version 1. Closes part or all of a position. direction is the closing direction: SELL closes a BUY, BUY closes a SELL. size is the amount to close. orderType MARKET is the usual choice.`,
      inputSchema: z.object({
        acknowledgeRisk,
        dealId: z.string().min(1).optional().describe('Deal id to close. Omit only when closing by epic and expiry.'),
        direction,
        size,
        orderType: z.enum(['MARKET', 'LIMIT', 'QUOTE']).optional(),
        timeInForce: z.enum(['FILL_OR_KILL', 'EXECUTE_AND_ELIMINATE']).optional(),
        epic: epic.optional(),
        expiry: expiry.optional(),
        level: z.number().optional(),
        quoteId: z.string().optional(),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, waitForConfirmation: wait, ...order }) =>
      ok(() =>
        client.closePosition(
          omitUndefined({
            dealId: order.dealId,
            direction: order.direction,
            size: order.size,
            orderType: order.orderType ?? 'MARKET',
            timeInForce: order.timeInForce ?? 'FILL_OR_KILL',
            epic: order.epic,
            expiry: order.expiry,
            level: order.level,
            quoteId: order.quoteId
          }),
          wait ?? true
        )
      )
  );

  server.registerTool(
    'ig_create_working_order',
    {
      title: 'Create a working order',
      description: `${TRADE_INTRO} POST /workingorders/otc version 2. Rests a LIMIT or STOP order at a level until it fills or is deleted. The IG field is type (LIMIT or STOP). timeInForce is GOOD_TILL_CANCELLED or GOOD_TILL_DATE. GOOD_TILL_DATE needs goodTillDate as yyyy/MM/dd HH:mm:ss in UTC or a millisecond timestamp.`,
      inputSchema: z.object({
        acknowledgeRisk,
        epic,
        expiry,
        direction,
        size,
        currencyCode,
        level: z.number().describe('Price at which the working order triggers.'),
        type: z.enum(['LIMIT', 'STOP']),
        timeInForce: z.enum(['GOOD_TILL_CANCELLED', 'GOOD_TILL_DATE']),
        goodTillDate: z.string().optional(),
        guaranteedStop: z.boolean().optional(),
        forceOpen: z.boolean().optional().describe('Defaults to true.'),
        stopLevel: z.number().optional(),
        stopDistance: z.number().optional(),
        limitLevel: z.number().optional(),
        limitDistance: z.number().optional(),
        dealReference: z.string().optional(),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, waitForConfirmation: wait, ...order }) =>
      ok(() =>
        client.createWorkingOrder(
          omitUndefined({
            epic: order.epic,
            expiry: order.expiry,
            direction: order.direction,
            size: order.size,
            currencyCode: order.currencyCode,
            level: order.level,
            type: order.type,
            timeInForce: order.timeInForce,
            goodTillDate: order.goodTillDate,
            guaranteedStop: order.guaranteedStop ?? false,
            forceOpen: order.forceOpen ?? true,
            stopLevel: order.stopLevel,
            stopDistance: order.stopDistance,
            limitLevel: order.limitLevel,
            limitDistance: order.limitDistance,
            dealReference: order.dealReference
          }),
          wait ?? true
        )
      )
  );

  server.registerTool(
    'ig_amend_working_order',
    {
      title: 'Amend a working order',
      description: `${TRADE_INTRO} PUT /workingorders/otc/{dealId} version 2. Changes a resting order’s level, type, stop, limit, or expiry. type and timeInForce are required by IG even when unchanged.`,
      inputSchema: z.object({
        acknowledgeRisk,
        dealId: z.string().min(1),
        type: z.enum(['LIMIT', 'STOP']),
        timeInForce: z.enum(['GOOD_TILL_CANCELLED', 'GOOD_TILL_DATE']),
        level: z.number().optional(),
        goodTillDate: z.string().optional(),
        guaranteedStop: z.boolean().optional(),
        stopLevel: z.number().optional(),
        stopDistance: z.number().optional(),
        limitLevel: z.number().optional(),
        limitDistance: z.number().optional(),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, waitForConfirmation: wait, dealId, ...order }) =>
      ok(() =>
        client.amendWorkingOrder(
          dealId,
          omitUndefined({
            type: order.type,
            timeInForce: order.timeInForce,
            level: order.level,
            goodTillDate: order.goodTillDate,
            guaranteedStop: order.guaranteedStop,
            stopLevel: order.stopLevel,
            stopDistance: order.stopDistance,
            limitLevel: order.limitLevel,
            limitDistance: order.limitDistance
          }),
          wait ?? true
        )
      )
  );

  server.registerTool(
    'ig_delete_working_order',
    {
      title: 'Delete a working order',
      description: `${TRADE_INTRO} DELETE /workingorders/otc/{dealId} version 2. Cancels a resting order. Does not close an already filled position.`,
      inputSchema: z.object({
        acknowledgeRisk,
        dealId: z.string().min(1),
        waitForConfirmation
      }),
      annotations: TRADE
    },
    async ({ acknowledgeRisk: _risk, dealId, waitForConfirmation: wait }) =>
      ok(() => client.deleteWorkingOrder(dealId, wait ?? true))
  );
}
