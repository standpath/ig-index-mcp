import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { IgClient } from '../src/ig/client.js';
import { createIgServer } from '../src/mcp/server.js';
import { TRADING_TOOL_NAMES } from '../src/mcp/tools/trading.js';
import { StreamManager } from '../src/streaming/manager.js';
import type { LightstreamerFactory } from '../src/streaming/types.js';
import { igPath, testConfig } from './helpers.js';

const factory: LightstreamerFactory = {
  createClient: () => {
    throw new Error('streaming client should not be created by tool listing');
  },
  createSubscription: () => {
    throw new Error('streaming subscription should not be created by tool listing');
  }
};

async function listedTools(readOnly: boolean): Promise<string[]> {
  const client = new IgClient(testConfig({ readOnly }), {
    fetch: async () => new Response('{}', { status: 500 })
  });
  const streams = new StreamManager(client, factory);
  const server = createIgServer({ client, streams });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'ig-test', version: '0.0.0' });
  await server.connect(serverTransport);
  await mcp.connect(clientTransport);
  try {
    const result = await mcp.listTools();
    return result.tools.map((tool) => tool.name);
  } finally {
    await mcp.close();
    await server.close();
  }
}

describe('MCP server', () => {
  it('lists read tools and omits trading tools in read-only mode', async () => {
    const names = await listedTools(true);
    assert.ok(names.includes('ig_get_dealing_rules'));
    assert.ok(names.includes('ig_stream_subscribe_prices'));
    assert.ok(names.includes('ig_get_historical_prices'));
    assert.ok(names.includes('ig_list_positions'));
    for (const name of TRADING_TOOL_NAMES) assert.equal(names.includes(name), false);
    const open = names.find((name) => name === 'ig_open_position');
    assert.equal(open, undefined);
  });

  it('registers trading tools when read-only mode is off', async () => {
    const names = await listedTools(false);
    for (const name of TRADING_TOOL_NAMES) assert.ok(names.includes(name), name);
    const prompts = await (async () => {
      const client = new IgClient(testConfig(), { fetch: async () => new Response('{}', { status: 500 }) });
      const server = createIgServer({ client, streams: new StreamManager(client, factory) });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcp = new Client({ name: 'ig-test', version: '0.0.0' });
      await server.connect(serverTransport);
      await mcp.connect(clientTransport);
      try {
        return await mcp.listPrompts();
      } finally {
        await mcp.close();
        await server.close();
      }
    })();
    assert.ok(prompts.prompts.some((prompt) => prompt.name === 'ig-pre-trade-check'));
  });

  it('calls the REST search tool through MCP and reads the session resource', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = igPath(new URL(String(input)));
      if (path === '/session' && init?.method === 'POST') {
        return new Response(JSON.stringify({ currentAccountId: 'ACCT1', lightstreamerEndpoint: 'https://example.test' }), {
          status: 200,
          headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'xst' }
        });
      }
      if (path === '/markets') return new Response(JSON.stringify({ markets: [{ epic: 'IX.D.FTSE.DAILY.IP' }] }), { status: 200 });
      return new Response(JSON.stringify({ errorCode: 'unexpected' }), { status: 500 });
    };
    const client = new IgClient(testConfig({ readOnly: true }), { fetch: fetchImpl });
    const server = createIgServer({ client, streams: new StreamManager(client, factory) });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: 'ig-test', version: '0.0.0' });
    await server.connect(serverTransport);
    await mcp.connect(clientTransport);
    try {
      const status = await mcp.callTool({ name: 'ig_session_status', arguments: {} });
      assert.equal(status.isError, undefined);
      const statusText = JSON.stringify(status);
      assert.equal(statusText.includes('super-secret-password'), false);
      assert.match(statusText, /demo/);
      const search = await mcp.callTool({ name: 'ig_search_markets', arguments: { searchTerm: 'FTSE' } });
      assert.match(JSON.stringify(search), /IX\.D\.FTSE\.DAILY\.IP/);
      const resource = await mcp.readResource({ uri: 'ig://session/status' });
      assert.match(JSON.stringify(resource), /ACCT1/);
      await assert.rejects(
        () =>
          mcp.callTool({
            name: 'ig_open_position',
            arguments: {
              acknowledgeRisk: true,
              epic: 'IX.D.FTSE.DAILY.IP',
              expiry: 'DFB',
              direction: 'BUY',
              size: 1,
              currencyCode: 'GBP'
            }
          }),
        /Tool ig_open_position not found/
      );
    } finally {
      await mcp.close();
      await server.close();
    }
  });
});
