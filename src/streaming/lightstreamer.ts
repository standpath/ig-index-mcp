import { createRequire } from 'node:module';
import type { FieldUpdate, LightstreamerFactory, LsClient, LsSubscription } from './types.js';

interface LsModule {
  LightstreamerClient: new (serverAddress: string, adapterSet?: string) => LsClient;
  Subscription: new (mode: string, items: string[], fields: string[]) => LsSubscription;
}

let modulePromise: Promise<LsModule> | undefined;

function loadModule(): Promise<LsModule> {
  modulePromise ??= Promise.resolve().then(() => {
    const require = createRequire(import.meta.url);
    return require('lightstreamer-client-node') as LsModule;
  });
  return modulePromise;
}

/** Official Lightstreamer Node.js client, loaded on the first streaming connect. */
export async function createNodeLightstreamerFactory(): Promise<LightstreamerFactory> {
  const ls = await loadModule();
  return {
    createClient(endpoint: string): LsClient {
      return new ls.LightstreamerClient(endpoint, 'DEFAULT');
    },
    createSubscription(mode, items, fields): LsSubscription {
      return new ls.Subscription(mode, items, fields);
    }
  };
}

export function coerceField(value: string | null): unknown {
  if (value == null) return null;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

export function fieldsOf(update: FieldUpdate, changedOnly: boolean): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const visit = changedOnly ? update.forEachChangedField : update.forEachField;
  visit.call(update, (name, _position, value) => {
    fields[name] = coerceField(value);
  });
  return fields;
}
