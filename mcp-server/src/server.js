import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PlaidlyMcpService, describePlaidlyError } from './service.js';

const paymentMethodSchema = z.object({
  chain: z.string().min(1),
  methodID: z.number().int().min(0),
  network: z.enum(['mainnet', 'testnet']),
  token: z.string().min(1),
});

function okResult(payload) {
  return {
    content: [{ text: JSON.stringify(payload, null, 2), type: 'text' }],
    structuredContent: payload,
  };
}

function errorResult(error, extra) {
  const described = describePlaidlyError(error);
  const payload = {
    error_code: described.code,
    message: described.message,
    ok: false,
    ...(extra ?? {}),
  };

  return {
    content: [{ text: JSON.stringify(payload, null, 2), type: 'text' }],
    isError: true,
    structuredContent: payload,
  };
}

export function createPlaidlyMcpServer(config, service = new PlaidlyMcpService(config)) {
  const server = new McpServer(
    {
      name: 'plaidly-mcp-server',
      version: '0.1.0',
    },
    {
      instructions:
        'Use register_merchant first for local sandbox runs when no API key is configured. The server remembers the last registered merchant so create_session and verify_webhook can omit api_key or secret after that.',
    },
  );

  server.registerTool(
    'register_merchant',
    {
      description:
        'Register a Plaidly merchant. Defaults to sandbox mode so the result can be used for local testnet and payment simulation flows.',
      inputSchema: {
        idempotency_key: z.string().min(1).optional(),
        name: z.string().min(1).describe('Merchant display name.'),
        remember: z.boolean().optional().describe('Store the returned merchant in process memory for later tool calls. Defaults to true.'),
        sandbox: z.boolean().optional().describe('Create a sandbox-only merchant. Defaults to true.'),
        webhook_url: z.string().url().optional(),
      },
    },
    async (input) => {
      try {
        const merchant = await service.registerMerchant(input);
        return okResult({
          merchant,
          ok: true,
          remembered: input.remember !== false,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'create_session',
    {
      description:
        'Create a merchant-scoped payment session. If api_key is omitted, the server uses the remembered merchant from register_merchant or PLAIDLY_API_KEY.',
      inputSchema: {
        amount: z.number().positive(),
        api_key: z.string().min(1).optional(),
        expires_in: z.string().min(1).describe('Examples: 15m, 45m, 1h.'),
        metadata: z.record(z.unknown()).optional(),
        paymentMethod: paymentMethodSchema,
        poll_attempts: z.number().int().positive().optional(),
        poll_interval_ms: z.number().int().positive().optional(),
        wait_for_terminal: z.boolean().optional().describe('Poll the public session endpoint until a terminal status is reached.'),
      },
    },
    async (input) => {
      try {
        const result = await service.createSession(input);
        return okResult({
          api_key_source: result.apiKeySource,
          ok: true,
          session: result.session,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'simulate_payment',
    {
      description:
        'Simulate settlement for a sandbox payment session via /v1/payment_sessions/{session_id}/simulate.',
      inputSchema: {
        poll_attempts: z.number().int().positive().optional(),
        poll_interval_ms: z.number().int().positive().optional(),
        session_id: z.string().min(1),
        wait_for_terminal: z.boolean().optional().describe('Poll until the session reaches a terminal status after simulation.'),
      },
    },
    async (input) => {
      try {
        const session = await service.simulatePayment(input);
        return okResult({
          ok: true,
          session,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'verify_webhook',
    {
      description:
        'Verify an X-Plaidly-Signature header against the raw webhook payload and parse the Plaidly event.',
      inputSchema: {
        now_unix: z.number().int().optional().describe('Override the current Unix timestamp when testing signature tolerance.'),
        payload: z.string().min(1).describe('Raw webhook JSON body, exactly as received over the wire.'),
        secret: z.string().min(1).optional().describe('Single webhook secret.'),
        secrets: z.array(z.string().min(1)).min(1).optional().describe('Multiple secrets for rotation overlap windows.'),
        signature_header: z.string().min(1).describe('Value of X-Plaidly-Signature, for example t=1718310000,v1=abc123...'),
        tolerance_seconds: z.number().int().positive().optional(),
      },
    },
    async (input) => {
      try {
        const result = service.verifyWebhook(input);
        return okResult({
          event: result.event,
          ok: true,
          secret_count: result.secretCount,
          secret_source: result.secretSource,
          verified: true,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'pay_x402_resource',
    {
      description:
        'Request a 402-protected resource and retry with an x402 proof. Proof comes from the tool input or PLAIDLY_X402_PROOF.',
      inputSchema: {
        body: z.string().optional().describe('Optional raw request body. Pass JSON as a string and set content-type accordingly.'),
        headers: z.record(z.string()).optional(),
        method: z.enum(['DELETE', 'GET', 'PATCH', 'POST', 'PUT']),
        payment_header: z.string().min(1).optional().describe('Override the outbound payment proof header. Defaults to X-Plaidly-Payment.'),
        proof: z.string().min(1).optional().describe('Static x402 proof used on retry.'),
        url: z.string().url(),
      },
    },
    async (input) => {
      try {
        const result = await service.payX402Resource(input);
        return okResult({
          body: result.body,
          headers: result.headers,
          ok: true,
          payment_header: result.paymentHeader,
          payment_required: result.paymentRequired,
          proof_source: result.proofSource,
          status: result.status,
          x402_challenge: result.x402Challenge,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}
