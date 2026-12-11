import { createHmac } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as plaidlyNode from '../../../dist/index.js';
import { PlaidlyMcpService } from '../service.js';

const { PLAIDLY_PAYMENT_HEADER } = plaidlyNode;

function createConfig(overrides = {}) {
  return {
    baseUrl: 'http://127.0.0.1:8080',
    maxRetries: 1,
    timeout: 1000,
    ...overrides,
  };
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = {};
    const headerEntries = init?.headers instanceof Headers
      ? init.headers.entries()
      : Object.entries(init?.headers ?? {});

    for (const [key, value] of headerEntries) {
      headers[key] = value;
    }

    const call = {
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers,
      method: init?.method ?? 'GET',
      url,
    };
    calls.push(call);
    return handler(call);
  };

  return { calls, fetch: fn };
}

function json(body, status = 200, headers) {
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {}),
    },
    status,
  });
}

test('registerMerchant remembers sandbox credentials and createSession reuses them', async () => {
  const { calls, fetch } = mockFetch((call) => {
    if (call.url.endsWith('/v1/merchants')) {
      return json({
        api_key: 'sk_sandbox',
        created_at: '2026-06-14T00:00:00Z',
        id: 'mer_1',
        name: 'Acme Sandbox',
        sandbox: true,
        webhook_secret: 'whsec_1',
      }, 201);
    }

    if (call.url.endsWith('/v1/payment_sessions')) {
      return json({
        address: 'addr_1',
        created_at: '2026-06-14T00:00:00Z',
        demo: false,
        expected_amount: 25,
        expires_at: '2026-06-14T00:15:00Z',
        merchant_id: 'mer_1',
        metadata: { order_id: 'ord_1' },
        paymentMethod: {
          chain: 'solana',
          methodID: 0,
          network: 'testnet',
          token: 'USDC',
        },
        received_amount: 0,
        session_id: 'ps_1',
        status: 'pending',
        updated_at: '2026-06-14T00:00:00Z',
      }, 201);
    }

    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  const service = new PlaidlyMcpService(createConfig(), fetch);
  const merchant = await service.registerMerchant({
    name: 'Acme Sandbox',
  });
  assert.equal(merchant.api_key, 'sk_sandbox');

  const result = await service.createSession({
    amount: 25,
    expires_in: '15m',
    metadata: { order_id: 'ord_1' },
    paymentMethod: {
      chain: 'solana',
      methodID: 0,
      network: 'testnet',
      token: 'USDC',
    },
  });

  assert.equal(result.apiKeySource, 'remembered');
  assert.equal(result.session.session_id, 'ps_1');
  assert.equal(calls[1].headers['X-API-Key'], 'sk_sandbox');
  assert.deepEqual(JSON.parse(calls[0].body), {
    name: 'Acme Sandbox',
    sandbox: true,
  });
});

test('verifyWebhook falls back to remembered webhook secret', async () => {
  const { fetch } = mockFetch(() =>
    json({
      api_key: 'sk_sandbox',
      created_at: '2026-06-14T00:00:00Z',
      id: 'mer_1',
      name: 'Acme Sandbox',
      sandbox: true,
      webhook_secret: 'whsec_1',
    }, 201),
  );

  const service = new PlaidlyMcpService(createConfig(), fetch);
  await service.registerMerchant({ name: 'Acme Sandbox' });

  const payload = JSON.stringify({
    amount: 10,
    chain: 'solana',
    currency: 'USDC',
    event_type: 'payment_session.completed',
    network: 'testnet',
    session_id: 'ps_1',
    status: 'completed',
    timestamp: '2026-06-14T00:00:00Z',
  });
  const timestamp = 1_718_310_000;
  const signature = createHmac('sha256', 'whsec_1')
    .update(`${timestamp}.${payload}`)
    .digest('hex');

  const result = service.verifyWebhook({
    now_unix: timestamp,
    payload,
    signature_header: `t=${timestamp},v1=${signature}`,
  });

  assert.equal(result.secretSource, 'remembered');
  assert.equal(result.event.session_id, 'ps_1');
});

test('payX402Resource retries with provided proof and returns parsed challenge', async () => {
  const challenge = {
    amount: '10',
    asset: 'USDC',
    network: 'testnet',
    payTo: 'merchant_1',
  };
  const encodedChallenge = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { calls, fetch } = mockFetch((call) => {
    const paymentHeader = call.headers[PLAIDLY_PAYMENT_HEADER] ?? call.headers[PLAIDLY_PAYMENT_HEADER.toLowerCase()];
    if (!paymentHeader) {
      return json(
        { error: 'payment required' },
        402,
        { 'PAYMENT-REQUIRED': encodedChallenge },
      );
    }

    return json({ ok: true, paid: true }, 200);
  });

  const service = new PlaidlyMcpService(createConfig(), fetch);
  const result = await service.payX402Resource({
    headers: { accept: 'application/json' },
    method: 'POST',
    proof: 'proof_123',
    url: 'https://example.test/protected',
  });

  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].headers[PLAIDLY_PAYMENT_HEADER] ?? calls[1].headers[PLAIDLY_PAYMENT_HEADER.toLowerCase()],
    'proof_123',
  );
  assert.equal(result.proofSource, 'input');
  assert.equal(result.status, 200);
  assert.equal(result.x402Challenge.asset, 'USDC');
});
