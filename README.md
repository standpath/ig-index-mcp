# ig-index-mcp

MCP server for the [IG Labs](https://labs.ig.com/) REST API and the IG streaming API (Lightstreamer). It exposes account, market, price, history, watchlist, and dealing tools to MCP clients, and it buffers live prices, chart candles, account updates, and trade confirms.

This project is not affiliated with IG Group. It is not financial advice.

**Risk warning.** Spread bets and CFDs are complex, leveraged products. You can lose money rapidly, and you can lose more than your deposit. Markets move, APIs fail, and an automated client can send orders you did not intend. Use a demo account until you have checked every call yourself.

## What you need

- Node.js 20 or newer
- An IG demo or live account
- An API key from the dealing platform, plus the username and password for that same environment

Demo keys only work against `https://demo-api.ig.com`. Live keys only work against `https://api.ig.com`.

### Create an API key

1. Open an IG account and log in to the dealing platform for the environment you want (demo or live).
2. Open **My Account → Settings → API** (the label is sometimes **API keys**).
3. Create a key and copy it. IG shows the key once.
4. The username is the identifier you use to log in. The password is the account password.

IG documents the REST surface at [labs.ig.com/rest-trading-api-reference.html](https://labs.ig.com/rest-trading-api-reference.html) and streaming at [labs.ig.com/streaming-api-reference.html](https://labs.ig.com/streaming-api-reference.html).

## Configure

Copy `.env.example` to `.env` or export the variables in the MCP client config. Never commit a real `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `IG_API_KEY` | | API key |
| `IG_USERNAME` | | Login identifier. `IG_IDENTIFIER` is accepted as an alias |
| `IG_PASSWORD` | | Account password |
| `IG_ACCOUNT_ID` | current account | Switch to this account after login |
| `IG_ENV` | `demo` | `demo` or `live` |
| `IG_SESSION_VERSION` | `2` | `2` uses CST and `X-SECURITY-TOKEN` (6 hours, extended while used, 72 hour maximum). `3` uses OAuth access and refresh tokens. Access tokens last about 60 seconds and are refreshed automatically. Streaming always needs CST tokens; a v3 session fetches them with `GET /session?fetchSessionTokens=true` |
| `IG_READ_ONLY` | `false` | `true` does not register order tools, and the client rejects dealing calls |
| `IG_BASE_URL` | from `IG_ENV` | Full gateway override, including `/gateway/deal` |
| `IG_NON_TRADING_PER_MINUTE` | `28` | Client-side pace. IG’s published account allowance is 30 non-trading requests per minute |
| `IG_TRADING_PER_MINUTE` | `20` | Client-side pace. Live’s published trading allowance is 100 per minute; demo is stricter |
| `IG_LOG` | `info` | `silent`, `info`, or `debug`. Secrets are scrubbed |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` |
| `MCP_HTTP_HOST` | `127.0.0.1` | HTTP bind address |
| `MCP_HTTP_PORT` | `3000` | HTTP port |
| `MCP_HTTP_PATH` | `/mcp` | Streamable HTTP path |

The server starts without credentials so a client can list tools. The first IG call fails with a clear message if `IG_API_KEY`, `IG_USERNAME`, or `IG_PASSWORD` is missing.

Set `IG_READ_ONLY=true` until you have confirmed the session is the account you expect. `IG_ENV=live` sends orders to the live account.

## Run

```bash
npm install
npm run build
npx ig-index-mcp          # stdio
npx ig-index-mcp http     # Streamable HTTP on 127.0.0.1:3000/mcp
npx ig-index-mcp smoke    # optional demo login; skips when credentials are absent
```

`GET /healthz` on the HTTP server returns `{ "ok": true }` and does not touch IG.

Stdio is what Claude Desktop and Cursor launch. Logs go to stderr. stdout is the MCP protocol stream.

The HTTP listener does not authenticate MCP clients. It holds your IG session in memory. Leave it on loopback, or put your own authenticating proxy in front before anyone else can reach it. Loopback binds check `Host` and `Origin` so a browser page cannot use DNS rebinding to call the port.

## Claude Desktop

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "ig-index": {
      "command": "npx",
      "args": ["-y", "ig-index-mcp"],
      "env": {
        "IG_API_KEY": "your-demo-key",
        "IG_USERNAME": "your-demo-username",
        "IG_PASSWORD": "your-demo-password",
        "IG_ENV": "demo",
        "IG_READ_ONLY": "true"
      }
    }
  }
}
```

## Cursor

`.cursor/mcp.json` in the project, or the global MCP config:

```json
{
  "mcpServers": {
    "ig-index": {
      "command": "npx",
      "args": ["-y", "ig-index-mcp"],
      "env": {
        "IG_API_KEY": "your-demo-key",
        "IG_USERNAME": "your-demo-username",
        "IG_PASSWORD": "your-demo-password",
        "IG_ENV": "demo",
        "IG_READ_ONLY": "true"
      }
    }
  }
}
```

For a server you already started with `ig-index-mcp http`:

```json
{
  "mcpServers": {
    "ig-index": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

## Tools

Order tools are registered only when `IG_READ_ONLY` is not true. They are annotated `destructiveHint: true` and `readOnlyHint: false`. Each one requires `acknowledgeRisk: true` and, by default, polls `GET /confirms/{dealReference}` until the deal is `ACCEPTED` or `REJECTED`.

Before any order, call `ig_get_dealing_rules`. A normal stop or limit must be at least `minNormalStopOrLimitDistance`. A guaranteed stop must be at least `minControlledRiskStopDistance`. Distances use the unit IG returns (`POINTS` or `PERCENTAGE`). The prompt `ig-pre-trade-check` walks through that checklist and does not place an order.

### Session and account

| Tool | IG call |
| --- | --- |
| `ig_session_status` | Local view of environment, account, and read-only mode. No tokens |
| `ig_login` | `POST /session` v2 or v3 |
| `ig_logout` | `DELETE /session` |
| `ig_switch_account` | `PUT /session` |
| `ig_list_accounts` | `GET /accounts` |
| `ig_get_preferences` | `GET /accounts/preferences` |
| `ig_set_trailing_stops` | `PUT /accounts/preferences` |
| `ig_get_api_allowances` | `GET /operations/application` |

### Markets, prices, sentiment

| Tool | IG call |
| --- | --- |
| `ig_search_markets` | `GET /markets?searchTerm` v1 |
| `ig_get_markets` | `GET /markets?epics` v2, up to 50 |
| `ig_get_market` | `GET /markets/{epic}` v3, plus a dealing-rules summary |
| `ig_get_dealing_rules` | Same market payload, reduced to size and stop distances |
| `ig_list_categories` | `GET /categories` |
| `ig_list_category_instruments` | `GET /categories/{id}/instruments` |
| `ig_browse_market_navigation` | `GET /marketnavigation` and `GET /marketnavigation/{nodeId}` |
| `ig_get_historical_prices` | `GET /prices/{epic}` v3. Defaults to 10 minute bars. Each point counts toward the weekly allowance (published default 10,000) |
| `ig_get_client_sentiment` | `GET /clientsentiment` |
| `ig_get_related_client_sentiment` | `GET /clientsentiment/related/{marketId}` |
| `ig_get_repeat_dealing_window` | `GET /repeat-dealing-window` |

Historical resolutions are `SECOND`, `MINUTE`, `MINUTE_2`, `MINUTE_3`, `MINUTE_5`, `MINUTE_10`, `MINUTE_15`, `MINUTE_30`, `HOUR`, `HOUR_2`, `HOUR_3`, `HOUR_4`, `DAY`, `WEEK`, `MONTH`. Chart streaming uses different scale names (`1MINUTE`, `5MINUTE`, `HOUR`, `SECOND`, `TICK`).

### Positions, orders, history, watchlists

| Tool | IG call | Dealing? |
| --- | --- | --- |
| `ig_list_positions` | `GET /positions` v2 | no |
| `ig_get_position` | `GET /positions/{dealId}` v2 | no |
| `ig_list_working_orders` | `GET /workingorders` v2 | no |
| `ig_get_deal_confirmation` | `GET /confirms/{dealReference}` | no |
| `ig_get_activity_history` | `GET /history/activity` v3, one page | no |
| `ig_get_transaction_history` | `GET /history/transactions` v2, one page | no |
| `ig_list_watchlists` | `GET /watchlists` | no |
| `ig_get_watchlist` | `GET /watchlists/{id}` | no |
| `ig_create_watchlist` | `POST /watchlists` | no |
| `ig_add_to_watchlist` | `PUT /watchlists/{id}` | no |
| `ig_remove_from_watchlist` | `DELETE /watchlists/{id}/{epic}` | no |
| `ig_delete_watchlist` | `DELETE /watchlists/{id}` | no |
| `ig_open_position` | `POST /positions/otc` v2 | yes |
| `ig_amend_position` | `PUT /positions/otc/{dealId}` v2 | yes |
| `ig_close_position` | `DELETE /positions/otc` v1 | yes |
| `ig_create_working_order` | `POST /workingorders/otc` v2 (`type` is `LIMIT` or `STOP`) | yes |
| `ig_amend_working_order` | `PUT /workingorders/otc/{dealId}` v2 | yes |
| `ig_delete_working_order` | `DELETE /workingorders/otc/{dealId}` v2 | yes |

Working-order paths are `/workingorders`, which is what IG’s own sample clients call. The labs HTML reference sometimes renders that path with a hyphen.

`forceOpen` defaults to true on new positions and working orders so an opposite position is not reduced by accident. Closing a position uses the opposite direction: `SELL` closes a `BUY`.

### Streaming

One Lightstreamer connection. IG allows 40 subscriptions on that connection. A second connection breaches IG’s terms and can get the API key suspended. The deprecated `MARKET` subscription (decommissioned 8 May 2026) is not used. Prices use `PRICE:{accountId}:{epic}` on the `Pricing` adapter.

| Tool | What it does |
| --- | --- |
| `ig_stream_connect` | Connect with the REST session’s `lightstreamerEndpoint` and `CST-…\|XST-…` password |
| `ig_stream_disconnect` | Drop every subscription and close the connection |
| `ig_stream_status` | Status and subscription ids. No tokens |
| `ig_stream_subscribe_prices` | MERGE price ticks. `depth` 1 or 5 |
| `ig_stream_subscribe_chart` | Candles (`SECOND`, `1MINUTE`, `5MINUTE`, `HOUR`) or `TICK` |
| `ig_stream_subscribe_account` | Balance, margin, equity, P&L |
| `ig_stream_subscribe_trades` | `CONFIRMS`, `OPU`, and `WOU`. JSON payloads are parsed |
| `ig_stream_unsubscribe` | Remove one subscription id |
| `ig_stream_snapshot` | Latest buffered values. Does not wait on the socket |
| `ig_stream_updates` | Events since a cursor. The last 200 events per subscription are kept |

Subscribe returns immediately with an id such as `price.IX.D.FTSE.DAILY.IP`, `chart.IX.D.FTSE.DAILY.IP.1MINUTE`, `account`, or `trades`. Read the buffer with the snapshot tool or with these resources:

- `ig://session/status`
- `ig://stream/snapshot`
- `ig://stream/sub/{subscriptionId}`

On a long-lived stdio connection, a 2025 client that calls `resources/subscribe` receives `notifications/resources/updated`. A 2026 client receives the same notification on `subscriptions/listen`. The HTTP server publishes those updates through the SDK handler, which delivers them to 2026 listen streams. Stateless 2025 HTTP cannot hold a resource subscription across requests; use the snapshot tools there. The buffer itself is process-wide, so later HTTP calls still see the latest values.

## Safety

- Credentials and session tokens are kept in memory. They are not written to logs. Error text is scrubbed if a secret string appears in it.
- v2 sessions are recreated once after HTTP 401. v3 access tokens refresh before the 10 second expiry window, and a failed refresh falls back to a full login.
- HTTP 403 allowance errors (`error.public-api.exceeded-*-allowance`) wait until the next minute boundary and retry once.
- Requests are spaced under the published per-minute allowances. That does not raise IG’s weekly historical-data cap. Keep `max` on `ig_get_historical_prices` small.
- Read-only mode removes the six dealing tools and makes the client throw before any dealing HTTP call. Watchlist edits, account switching, and the trailing-stop preference remain available.
- This package is one IG login per process. It is not a multi-tenant host.

## Deliberately not covered

- Sprint, binary, and knockout order endpoints
- DMA and stockbroking
- Indicative costs and charges, including the PDF quote
- Disabling the API key or changing its allowances (`PUT /operations/application` and `/operations/application/disable`)
- Encrypted-password login (`GET /session/encryptionKey`), which some regions require
- The deprecated `MARKET` / `L1` stream
- More than one Lightstreamer connection
- The FIX API
- History v1’s path form (every value comes back as a string). Activity uses v3 and transactions use v2
- Automatic paging. History and prices return one page so a tool call cannot walk the whole allowance by itself

## Develop

```bash
npm install
npm test
npm run lint
npm run build
```

Tests mock HTTP and Lightstreamer. They do not call IG. `npm run smoke` logs in to demo when credentials are present, prints the account id and one market’s minimum size and stop, and never prints the key, password, or tokens. It refuses to run when `IG_ENV=live`.

The published binary is `dist/cli.js` (`ig-index-mcp`). `prepublishOnly` compiles TypeScript.

## Distributing it as a connector

This repository is a single-tenant server: one set of IG credentials in the environment. Public directories (Claude desktop extensions, Claude remote connectors, ChatGPT apps, Grok connectors) need a different trust model.

**Claude Desktop, local.** Ship an MCP bundle (desktop extension) whose command is `npx -y ig-index-mcp` over stdio. Put the IG key, username, and password in the user’s local config or the extension’s secret settings, not in the bundle and not in a screenshot. Keep `IG_READ_ONLY=true` as the documented default for a first install. The dealing tools already carry destructive annotations so the host can ask before it runs them.

**Claude remote connector.** Host `ig-index-mcp http` behind TLS. Do not bind it open with one shared IG login. Put OAuth in front of the MCP endpoint (the SDK does not verify tokens itself) and, after the user authenticates to *your* service, load that user’s IG credentials from a vault. IG’s retail REST login is an API key plus username and password, not a third-party OAuth grant you can hand to Claude. Your service collects those secrets once, encrypts them per user, and the MCP process uses only that user’s session. Stream updates need a sticky process or a shared buffer; this package keeps the Lightstreamer client in memory.

**ChatGPT apps and connectors.** Same remote shape: Streamable HTTP, OAuth for the connector, and a per-user vault for IG secrets. The model must never see the password or the CST. Tool results from this server already omit them. A review will expect the risk warning, a demo-first setup, and confirmation on order tools. Destructive MCP annotations and `acknowledgeRisk` are the hooks; the product UI still has to show the order before it is sent if you want a human confirmation step that does not depend on the model.

**Grok.** Use the same hosted Streamable HTTP endpoint if the connector is remote, or the stdio `npx` command if the client runs the server locally. Keep IG credentials in your vault or in the user’s local environment. Do not put a live IG password in a shared bot configuration.

In every hosted case the operator, not this package, is responsible for encryption at rest, isolating tenants, rate limiting per user, and an audit log of dealing calls that does not store secrets.
