import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { IgClient } from '../ig/client.js';
import type { StreamManager } from '../streaming/manager.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';
import { registerResources } from './resources.js';
import { registerReadTools } from './tools/read.js';
import { registerStreamTools } from './tools/stream.js';
import { registerTradingTools } from './tools/trading.js';

export interface IgServerDeps {
  client: IgClient;
  streams: StreamManager;
}

const INSTRUCTIONS = [
  'IG Index (IG Group) REST and Lightstreamer MCP server for spread betting and CFDs.',
  'Call ig_session_status before trading. IG_ENV defaults to demo. IG_READ_ONLY=true removes order tools.',
  'Before opening or amending a position, call ig_get_dealing_rules.',
  'Stops must be at least minNormalStopOrLimitDistance. Guaranteed stops must be at least minControlledRiskStopDistance.',
  'Order tools require acknowledgeRisk true and place a real order on the active account.',
  'Streaming tools buffer the latest ticks. Read ig_stream_snapshot or ig://stream/sub/{id}; do not open a second Lightstreamer connection.',
  'Historical prices consume the weekly data allowance.',
  'This server is not IG Group and is not financial advice. Leveraged trading can lose more than the stake.'
].join(' ');

export function createIgServer(deps: IgServerDeps): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION, title: 'IG Index' },
    {
      capabilities: { resources: { subscribe: true } },
      instructions: INSTRUCTIONS
    }
  );
  registerReadTools(server, deps.client);
  registerStreamTools(server, deps.streams);
  if (!deps.client.readOnly) registerTradingTools(server, deps.client);
  registerResources(server, deps.client, deps.streams);
  server.registerPrompt(
    'ig-pre-trade-check',
    {
      title: 'Pre-trade checklist',
      description: 'Steps to follow before calling any IG trading tool.',
      argsSchema: z.object({
        epic: z.string().describe('Market epic under consideration.')
      })
    },
    ({ epic }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: [
              `Review ${epic} before any IG order.`,
              '1. Call ig_session_status and say whether the environment is demo or live and whether trading tools are enabled.',
              '2. Call ig_get_dealing_rules. State minDealSize, minNormalStopOrLimitDistance, and minControlledRiskStopDistance with their units.',
              '3. State direction, size, order type, stop, and limit, and whether each distance clears the dealing rule.',
              '4. Wait for an explicit user confirmation before calling a trading tool with acknowledgeRisk true.',
              'Do not place an order in this step.'
            ].join('\n')
          }
        }
      ]
    })
  );
  return server;
}
