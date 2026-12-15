import type { CallToolResult } from '@modelcontextprotocol/server';

export function toolJson(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

export function toolError(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  return { isError: true, content: [{ type: 'text', text: message }] };
}

export async function ok(run: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return toolJson(await run());
  } catch (error) {
    return toolError(error);
  }
}
