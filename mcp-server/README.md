# Plaidly MCP Server

Runnable stdio MCP server for Plaidly sandbox and x402 flows.

This package stays separate from the published SDK so the parent package can
remain a plain library while the MCP runtime carries its own dependencies and
scripts.

## Tools

- `register_merchant` — register a merchant, defaulting to `sandbox: true`
- `create_session` — create a merchant-scoped payment session
- `simulate_payment` — settle a sandbox session via `/simulate`
- `verify_webhook` — verify a Plaidly webhook signature and parse the event
- `pay_x402_resource` — retry a 402-protected resource with a supplied or env-provided proof

The server remembers the most recently registered merchant in-process, so a
later `create_session` or `verify_webhook` call can omit `api_key` or `secret`
when they came from the same `register_merchant` result.

## Install

From `/Users/anton_1/breadthfirst/src/plaidly/plaidly-node`:

```bash
npm run build
cd mcp-server
npm install
npm run build
```

## Run locally

```bash
PLAIDLY_BASE_URL=http://127.0.0.1:8080 npm start
```

Recommended env for local sandbox work:

- `PLAIDLY_BASE_URL` — Plaidly API base URL. Use `http://127.0.0.1:8080` for a local API.
- `PLAIDLY_API_KEY` — optional default merchant API key for `create_session`.
- `PLAIDLY_WEBHOOK_SECRET` — optional default webhook secret for `verify_webhook`.
- `PLAIDLY_X402_PROOF` — optional static proof used by `pay_x402_resource` when the tool input does not provide `proof`.
- `PLAIDLY_TIMEOUT_MS` — optional HTTP timeout override, default `30000`.
- `PLAIDLY_MAX_RETRIES` — optional retry override for transient 502/503/504 responses, default `3`.

If you do not set `PLAIDLY_API_KEY`, start by calling `register_merchant` and
use the returned `api_key`, or let the server reuse the remembered merchant
from that call.

## Claude Desktop / Codex example

```json
{
  "mcpServers": {
    "plaidly": {
      "command": "node",
      "args": [
        "/Users/anton_1/breadthfirst/src/plaidly/plaidly-node/mcp-server/dist/index.js"
      ],
      "env": {
        "PLAIDLY_BASE_URL": "http://127.0.0.1:8080",
        "PLAIDLY_X402_PROOF": "sandbox-proof"
      }
    }
  }
}
```
