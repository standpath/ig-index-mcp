const SECRET_KEYS = new Set([
  'password',
  'identifier',
  'apikey',
  'api_key',
  'x-ig-api-key',
  'cst',
  'x-security-token',
  'authorization',
  'access_token',
  'refresh_token',
  'accesstoken',
  'refreshtoken',
  'oauthToken'.toLowerCase()
]);

/** Replace known credential fields. Does not log anything. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (SECRET_KEYS.has(key.toLowerCase())) out[key] = '[redacted]';
    else out[key] = redact(inner);
  }
  return out;
}

/** Remove known secret strings from a message before it is logged or returned. */
export function scrubSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}
