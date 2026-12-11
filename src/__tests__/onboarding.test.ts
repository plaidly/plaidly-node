import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PlaidlyClient } from '../client';
import {
  createDemoPaymentSessionAndWait,
  getReceiptIfSettled,
  onboardSandboxWithSimulation,
  isTerminalSessionStatus,
} from '../onboarding';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function mockFetch(handler: (call: Call) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string, string> = {};
    const h = init?.headers as Record<string, string> | undefined;
    if (h) for (const [k, v] of Object.entries(h)) headers[k] = v;
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

test('isTerminalSessionStatus follows SDK terminal-state contract', () => {
  assert.equal(isTerminalSessionStatus('completed'), true);
  assert.equal(isTerminalSessionStatus('pending'), false);
});

test('createDemoPaymentSessionAndWait polls for terminal status', async () => {
  let getCount = 0;
  const statuses = ['pending', 'completed'];
  const { fetch, calls } = mockFetch((call) => {
    if (call.method === 'POST' && call.url.endsWith('/v1/payment_sessions/demo')) {
      return json(
        {
          session_id: 'ps_demo',
          merchant_id: 'm_1',
          expected_amount: 1,
          received_amount: 0,
          address: 'addr',
          status: 'pending',
          metadata: {},
          expires_at: 'now',
          created_at: 'now',
          updated_at: 'now',
          demo: true,
          paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
        },
        201,
      );
    }

    if (call.method === 'GET' && call.url.endsWith('/v1/payment_sessions/ps_demo')) {
      const status = statuses[Math.min(getCount, statuses.length - 1)];
      getCount += 1;
      return json({
        session_id: 'ps_demo',
        merchant_id: 'm_1',
        expected_amount: 1,
        received_amount: 1,
        address: 'addr',
        status,
        metadata: {},
        expires_at: 'now',
        created_at: 'now',
        updated_at: 'now',
        demo: true,
        paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
      });
    }

    return new Response('not found', { status: 404 });
  });

  const client = new PlaidlyClient({ fetch });
  const session = await createDemoPaymentSessionAndWait(
    client,
    {},
    {
      attempts: 3,
      intervalMs: 0,
    },
  );

  assert.equal(session.status, 'completed');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://api.plaidly.io/v1/payment_sessions/demo');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].url, 'https://api.plaidly.io/v1/payment_sessions/ps_demo');
  assert.equal(calls[2].method, 'GET');
  assert.equal(calls[2].url, 'https://api.plaidly.io/v1/payment_sessions/ps_demo');
});

test('onboardSandboxWithSimulation creates demo, simulates, waits, and fetches receipt', async () => {
  const getStatuses = ['pending', 'completed'];
  let getCount = 0;

  const { fetch, calls } = mockFetch((call) => {
    if (call.method === 'POST' && call.url.endsWith('/v1/payment_sessions/demo')) {
      return json(
        {
          session_id: 'ps_demo',
          merchant_id: 'm_1',
          expected_amount: 10,
          received_amount: 0,
          address: 'addr',
          status: 'pending',
          metadata: {},
          expires_at: 'now',
          created_at: 'now',
          updated_at: 'now',
          demo: true,
          paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
        },
        201,
      );
    }

    if (call.method === 'POST' && call.url.endsWith('/v1/payment_sessions/ps_demo/simulate')) {
      return json({
        session_id: 'ps_demo',
        merchant_id: 'm_1',
        expected_amount: 10,
        received_amount: 10,
        address: 'addr',
        status: 'pending',
        metadata: {},
        expires_at: 'now',
        created_at: 'now',
        updated_at: 'now',
        demo: true,
        paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
      });
    }

    if (call.method === 'GET' && call.url.endsWith('/v1/payment_sessions/ps_demo')) {
      const status = getStatuses[Math.min(getCount, getStatuses.length - 1)];
      getCount += 1;
      return json({
        session_id: 'ps_demo',
        merchant_id: 'm_1',
        expected_amount: 10,
        received_amount: 10,
        address: 'addr',
        status,
        metadata: {},
        expires_at: 'now',
        created_at: 'now',
        updated_at: 'now',
        demo: true,
        paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
      });
    }

    if (call.method === 'GET' && call.url.endsWith('/v1/payment_sessions/ps_demo/receipt')) {
      return new Response(new Blob(['PDF_BINARY'], { type: 'application/pdf' }));
    }

    return new Response('not found', { status: 404 });
  });

  const client = new PlaidlyClient({ fetch });
  const result = await onboardSandboxWithSimulation(
    client,
    {
      chain: 'solana',
      token: 'USDC',
      network: 'testnet',
    },
    {
      simulate: true,
      attempts: 3,
      intervalMs: 0,
      includeReceipt: true,
    },
  );

  assert.equal(result.demoSession.status, 'pending');
  assert.equal(result.terminalSession.status, 'completed');
  assert.equal(!!result.receipt, true);
  if (!result.receipt) return;
  assert.equal(await result.receipt.text(), 'PDF_BINARY');
  assert.equal(calls.filter((c) => c.url.endsWith('/v1/payment_sessions/demo')).length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith('/v1/payment_sessions/ps_demo/simulate')).length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith('/v1/payment_sessions/ps_demo/receipt')).length, 1);
});

test('getReceiptIfSettled rejects non-settled sessions', async () => {
  const { fetch } = mockFetch(() =>
    json({
      session_id: 'ps_pending',
      merchant_id: 'm_1',
      expected_amount: 10,
      received_amount: 0,
      address: 'addr',
      status: 'pending',
      metadata: {},
      expires_at: 'now',
      created_at: 'now',
      updated_at: 'now',
      demo: false,
      paymentMethod: { methodID: 0, chain: 'solana', token: 'USDC', network: 'testnet' },
    }),
  );
  const client = new PlaidlyClient({ fetch });

  await assert.rejects(
    () => getReceiptIfSettled(client, 'ps_pending'),
    /is not settled: pending/,
  );
});
