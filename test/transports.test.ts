import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  return { ...env, IG_DOTENV: '0', IG_LOG: 'silent', IG_READ_ONLY: 'true', IG_ENV: 'demo', ...extra };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe('transports', () => {
  it('starts on stdio and lists tools', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/cli.ts'],
      env: childEnv({}),
      stderr: 'pipe'
    });
    const client = new Client({ name: 'ig-stdio-test', version: '0.0.0' });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      assert.ok(listed.tools.some((tool) => tool.name === 'ig_get_dealing_rules'));
      assert.ok(listed.tools.some((tool) => tool.name === 'ig_stream_subscribe_trades'));
      assert.equal(listed.tools.some((tool) => tool.name === 'ig_open_position'), false);
    } finally {
      await client.close();
    }
  });

  it('starts on Streamable HTTP and lists tools', async () => {
    const port = await freePort();
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'http'], {
      env: childEnv({ MCP_HTTP_HOST: '127.0.0.1', MCP_HTTP_PORT: String(port), MCP_HTTP_PATH: '/mcp' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    try {
      const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`HTTP server did not start.\n${stderr}`)), 15_000);
        child.stderr?.on('data', () => {
          if (stderr.includes('Streamable HTTP ready')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`HTTP server exited ${code}.\n${stderr}`));
        });
      });
      await ready;
      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(health.status, 200);
      const client = new Client({ name: 'ig-http-test', version: '0.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
      try {
        await client.connect(transport);
        const listed = await client.listTools();
        assert.ok(listed.tools.length > 20);
        assert.ok(listed.tools.some((tool) => tool.name === 'ig_search_markets'));
      } finally {
        await client.close();
      }
    } finally {
      child.kill('SIGTERM');
      await once(child, 'exit').catch(() => undefined);
    }
  });
});
