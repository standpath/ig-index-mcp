#!/usr/bin/env node
import { createServer } from 'node:http';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { type McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from './config.js';
import { loadDotEnv } from './dotenv.js';
import { IgClient } from './ig/client.js';
import { notifyStreamResources } from './mcp/resources.js';
import { createIgServer } from './mcp/server.js';
import { createNodeLightstreamerFactory } from './streaming/lightstreamer.js';
import { StreamManager } from './streaming/manager.js';
import { runSmoke } from './smoke.js';

type Command = 'stdio' | 'http' | 'smoke' | 'help';

function command(): Command {
  const arg = process.argv[2];
  if (arg === '--help' || arg === '-h' || arg === 'help') return 'help';
  if (arg === 'smoke') return 'smoke';
  if (arg === 'http') return 'http';
  if (arg === 'stdio') return 'stdio';
  if ((process.env.MCP_TRANSPORT ?? '').toLowerCase() === 'http') return 'http';
  return 'stdio';
}

function help(): void {
  console.error(`ig-index-mcp

Usage:
  ig-index-mcp            stdio MCP server (Claude Desktop, Cursor)
  ig-index-mcp http       Streamable HTTP MCP server
  ig-index-mcp smoke      optional demo login check when credentials are set

Environment: see .env.example
  IG_API_KEY, IG_USERNAME, IG_PASSWORD
  IG_ENV=demo|live (default demo)
  IG_READ_ONLY=true|false (default false)
  IG_SESSION_VERSION=2|3 (default 2)
  MCP_HTTP_HOST, MCP_HTTP_PORT, MCP_HTTP_PATH
`);
}

function warnConfig(): void {
  const config = loadConfig();
  if (config.env === 'live') {
    console.error('[ig-index-mcp] IG_ENV=live. Orders go to the live IG account.');
  }
  if (config.readOnly) {
    console.error('[ig-index-mcp] IG_READ_ONLY=true. Trading tools are not registered.');
  } else {
    console.error('[ig-index-mcp] Trading tools are enabled. Set IG_READ_ONLY=true to disable them.');
  }
}

function buildContext() {
  const config = loadConfig();
  const client = new IgClient(config);
  const streams = new StreamManager(client, () => createNodeLightstreamerFactory());
  return { config, client, streams };
}

function startStdio(): void {
  warnConfig();
  const ctx = buildContext();
  let active: McpServer | undefined;
  const handle = serveStdio(() => {
    active = createIgServer(ctx);
    return active;
  });
  ctx.streams.onUpdate((uris) => {
    if (active) notifyStreamResources(active, uris);
  });
  console.error('[ig-index-mcp] stdio ready');
  const shutdown = () => {
    void handle.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function startHttp(): void {
  warnConfig();
  const ctx = buildContext();
  const handler = createMcpHandler(() => createIgServer(ctx));
  ctx.streams.onUpdate((uris) => {
    for (const uri of uris) handler.notify.resourceUpdated(uri);
  });
  const nodeHandler = toNodeHandler(handler);
  const loopback = ctx.config.httpHost === '127.0.0.1' || ctx.config.httpHost === 'localhost' || ctx.config.httpHost === '::1';
  const validateHost = loopback ? localhostHostValidation() : undefined;
  const validateOrigin = loopback ? localhostOriginValidation() : undefined;
  if (!loopback) {
    console.error(
      '[ig-index-mcp] HTTP is not bound to loopback. Put an authenticating proxy in front. This process holds the IG session.'
    );
  }
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    const pathOnly = url.split('?')[0] ?? url;
    if (req.method === 'GET' && (pathOnly === '/healthz' || pathOnly === '/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: 'ig-index-mcp' }));
      return;
    }
    if (pathOnly !== ctx.config.httpPath) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    if (validateHost && !validateHost(req, res)) return;
    if (validateOrigin && !validateOrigin(req, res)) return;
    void nodeHandler(req, res);
  });
  server.listen(ctx.config.httpPort, ctx.config.httpHost, () => {
    console.error(
      `[ig-index-mcp] Streamable HTTP ready at http://${ctx.config.httpHost}:${ctx.config.httpPort}${ctx.config.httpPath}`
    );
  });
  const shutdown = () => {
    void handler.close();
    server.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function main(): Promise<void> {
  loadDotEnv();
  const selected = command();
  if (selected === 'help') {
    help();
    return;
  }
  if (selected === 'smoke') {
    await runSmoke();
    return;
  }
  if (selected === 'http') {
    startHttp();
    return;
  }
  startStdio();
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'ig-index-mcp failed';
  console.error(`[ig-index-mcp] ${message}`);
  process.exit(1);
});
