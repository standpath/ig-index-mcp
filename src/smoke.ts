import { loadConfig } from './config.js';
import { credentialsConfigured } from './config.js';
import { loadDotEnv } from './dotenv.js';
import { IgClient } from './ig/client.js';

/**
 * Optional live check against a demo account. Skips cleanly when credentials are absent.
 * Prints account ids and one market summary. Never prints tokens, the API key, or the password.
 */
export async function runSmoke(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  if (!credentialsConfigured(config)) {
    console.error('[ig-index-mcp] smoke skipped: set IG_API_KEY, IG_USERNAME, and IG_PASSWORD to run it.');
    return;
  }
  if (config.env === 'live') {
    console.error('[ig-index-mcp] smoke refused: set IG_ENV=demo. This check does not run against live.');
    process.exitCode = 2;
    return;
  }
  const client = new IgClient({ ...config, readOnly: true, logLevel: 'silent' });
  const session = await client.login();
  console.error(
    `[ig-index-mcp] smoke login ok env=${session.environment} account=${session.accountId ?? 'unknown'} dealingEnabled=${String(session.dealingEnabled)}`
  );
  const accounts = await client.listAccounts();
  const accountCount = Array.isArray((accounts as { accounts?: unknown }).accounts)
    ? (accounts as { accounts: unknown[] }).accounts.length
    : undefined;
  console.error(`[ig-index-mcp] smoke accounts response received${accountCount !== undefined ? ` count=${accountCount}` : ''}`);
  const search = await client.searchMarkets('FTSE');
  const markets = (search as { markets?: Array<{ epic?: string }> }).markets;
  const epic = markets?.[0]?.epic;
  if (epic) {
    const rules = await client.getDealingRules(epic);
    console.error(
      `[ig-index-mcp] smoke market ${rules.epic ?? epic} status=${rules.marketStatus ?? 'unknown'} minDeal=${rules.minDealSize?.value ?? 'n/a'} minStop=${rules.minNormalStopOrLimitDistance?.value ?? 'n/a'}`
    );
  } else {
    console.error('[ig-index-mcp] smoke search returned no epic; login still succeeded.');
  }
  await client.logout();
  console.error('[ig-index-mcp] smoke done');
}

const entry = process.argv[1] ?? '';
if (entry.endsWith('smoke.ts') || entry.endsWith('smoke.js')) {
  runSmoke().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'smoke failed';
    console.error(`[ig-index-mcp] ${message}`);
    process.exit(1);
  });
}
