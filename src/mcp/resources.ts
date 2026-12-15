import { type McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import type { IgClient } from '../ig/client.js';
import type { StreamManager } from '../streaming/manager.js';

const subscribed = new WeakMap<McpServer, Set<string>>();

function variable(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Resources mirror the stream buffer. 2025 clients opt in with resources/subscribe.
 * 2026 clients opt in with subscriptions/listen; the stdio and HTTP entries deliver
 * notifications/resources/updated for those listeners.
 */
export function registerResources(server: McpServer, client: IgClient, streams: StreamManager): void {
  const watched = new Set<string>();
  subscribed.set(server, watched);

  server.server.setRequestHandler('resources/subscribe', (request) => {
    watched.add(request.params.uri);
    return {};
  });
  server.server.setRequestHandler('resources/unsubscribe', (request) => {
    watched.delete(request.params.uri);
    return {};
  });

  server.registerResource(
    'ig-session',
    'ig://session/status',
    {
      title: 'IG session status',
      description: 'Environment, account, and whether trading tools are enabled. No credentials.',
      mimeType: 'application/json'
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(client.publicSession(), null, 2)
        }
      ]
    })
  );

  server.registerResource(
    'ig-stream-snapshot',
    'ig://stream/snapshot',
    {
      title: 'All streamed values',
      description: 'Latest value of every Lightstreamer subscription buffered by this process.',
      mimeType: 'application/json'
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(streams.snapshot(), null, 2)
        }
      ]
    })
  );

  server.registerResource(
    'ig-stream-subscription',
    new ResourceTemplate('ig://stream/sub/{subscriptionId}', {
      list: async () => ({
        resources: streams.list().map((sub) => ({
          uri: `ig://stream/sub/${encodeURIComponent(sub.id)}`,
          name: sub.id,
          mimeType: 'application/json',
          description: `${sub.kind} subscription ${sub.items.join(', ')}`
        }))
      })
    }),
    {
      title: 'One streamed subscription',
      description: 'Latest values for a subscription id such as price.IX.D.FTSE.DAILY.IP, account, or trades.',
      mimeType: 'application/json'
    },
    async (uri, variables) => {
      const id = variable(variables.subscriptionId);
      const snap = streams.snapshot(id);
      if (!snap || Array.isArray(snap)) {
        throw new Error(`No stream subscription "${id}".`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(snap, null, 2)
          }
        ]
      };
    }
  );
}

export function notifyStreamResources(server: McpServer, uris: readonly string[]): void {
  const watched = subscribed.get(server);
  const version = server.server.getNegotiatedProtocolVersion() ?? '';
  const modern = version.includes('2026');
  for (const uri of uris) {
    if (!modern && !watched?.has(uri)) continue;
    void server.server.sendResourceUpdated({ uri }).catch(() => undefined);
  }
}
