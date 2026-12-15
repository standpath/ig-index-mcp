export class IgConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IgConfigError';
  }
}

export class TradingDisabledError extends Error {
  constructor() {
    super(
      'Trading is disabled (IG_READ_ONLY=true). This server will not open, amend, or close positions or working orders.'
    );
    this.name = 'TradingDisabledError';
  }
}

export class IgApiError extends Error {
  readonly status: number;
  readonly errorCode: string;
  readonly method: string;
  readonly path: string;

  constructor(status: number, errorCode: string, method: string, path: string, detail?: string) {
    super(detail ?? `IG API ${status} ${errorCode} (${method} ${path})`);
    this.name = 'IgApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.method = method;
    this.path = path;
  }
}

export class IgTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IgTransportError';
  }
}

export function extractErrorCode(body: unknown): string {
  if (!body || typeof body !== 'object' || !('errorCode' in body)) return 'unknown';
  const code = (body as { errorCode?: unknown }).errorCode;
  return typeof code === 'string' && code ? code : 'unknown';
}

export function isAllowanceError(code: string): boolean {
  return code.startsWith('error.public-api.exceeded-') && code.endsWith('-allowance');
}
