import { existsSync, readFileSync } from 'node:fs';

/**
 * Load a local .env file without overriding variables that are already set.
 * Values are never written to logs. Missing files are ignored.
 * Set IG_DOTENV=0 to skip loading.
 */
export function loadDotEnv(file = '.env'): void {
  if (process.env.IG_DOTENV === '0') return;
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = body.indexOf('=');
    if (eq <= 0) {
      console.error(`[ig-index-mcp] Ignoring unreadable .env line ${i + 1}`);
      continue;
    }
    const key = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      console.error(`[ig-index-mcp] Ignoring unreadable .env line ${i + 1}`);
      continue;
    }
    if (process.env[key] !== undefined) continue;
    let value = body.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
