export { loadConfig, DEMO_BASE_URL, LIVE_BASE_URL } from './config.js';
export type { AppConfig } from './config.js';
export { IgClient } from './ig/client.js';
export { summarizeDealingRules } from './ig/dealing-rules.js';
export { StreamManager } from './streaming/manager.js';
export { createNodeLightstreamerFactory } from './streaming/lightstreamer.js';
export { createIgServer } from './mcp/server.js';
export { TRADING_TOOL_NAMES } from './mcp/tools/trading.js';
export { SERVER_NAME, SERVER_VERSION } from './version.js';
