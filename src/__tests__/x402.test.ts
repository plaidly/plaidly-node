import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  ErrX402ProofUnavailable,
  PAYMENT_REQUIRED_HEADER,
  PLAIDLY_PAYMENT_HEADER,
  X402Facilitator,
  X402ProofProvider,
  parseX402Challenge,
  parseX402ChallengeFromHeader,
  ErrInvalidX402Challenge,
  retryRequestWithX402Proof,
  resolveX402Proof,
  X402RequestExecutor,
  X402Challenge,
} from '../x402';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

const CHALLENGE = {
  version: '1',
  scheme: 'exact',
  network: 'base-mainnet',
  maxAmountRequired: '1000000',
  amount: '500000',
  asset: 'USDC',
  payTo: '0xProvider',
  recipient: '0xRecipient',
  memo: 'memo-abc',
  resource: 'https://api.plaidly.io',
  description: 'test challenge',
  source: 'header',
};

test('parseX402Challenge parses PAYMENT-REQUIRED header payload', async () => {
  const payload = Buffer.from(JSON.stringify(CHALLENGE), 'utf8').toString('base64');
  const response = new Response('ignored', {
    status: 402,
    headers: {
      [PAYMENT_REQUIRED_HEADER]: payload,
    },
  });

  const parsed = await parseX402Challenge(response);
  assert.equal(parsed.version, '1');
  assert.equal(parsed.asset, 'USDC');
  assert.equal(parsed.extra?.source, 'header');
});

test('parseX402Challenge falls back to JSON body when header is absent', async () => {
  const response = json(CHALLENGE, 402);
  const parsed = await parseX402Challenge(response);
  assert.equal(parsed.network, 'base-mainnet');
  assert.equal(parsed.payTo, '0xProvider');
});

test('retryRequestWithX402Proof uses proof provider and retries with payment header', async () => {
  const payload = Buffer.from(JSON.stringify(CHALLENGE), 'utf8').toString('base64');
  const calls: Array<{ proof: string; header: string }> = [];
  const firstRequestBody = json(CHALLENGE, 402, { PAYMENT_REQUIRED_HEADER: payload });

  const requests: Promise<Response>[] = [
    Promise.resolve(firstRequestBody),
    Promise.resolve(json({ status: 'ok' })),
  ];

  const provider: X402ProofProvider = {
    createProof: async () => 'provider-proof',
    verifyProof: async () => true,
  };

  const doRequest: X402RequestExecutor = async (proof, _paymentHeader) => {
    calls.push({ proof, header: _paymentHeader });
    return requests.shift() as Promise<Response>;
  };

  const response = await retryRequestWithX402Proof(doRequest, {
    proofProvider: provider,
    paymentHeader: PLAIDLY_PAYMENT_HEADER,
  });

  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(body, JSON.stringify({ status: 'ok' }));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].proof, '');
  assert.equal(calls[1].proof, 'provider-proof');
  assert.equal(calls[1].header, PLAIDLY_PAYMENT_HEADER);
});

test('retryRequestWithX402Proof falls back to facilitator when provider absent', async () => {
  const payload = Buffer.from(JSON.stringify(CHALLENGE), 'utf8').toString('base64');
  const calls = {
    facilitator: 0,
    requests: 0,
  };

  const doRequest: X402RequestExecutor = async (proof, _paymentHeader) => {
    calls.requests += 1;
    if (calls.requests === 1) {
      return json(CHALLENGE, 402, { PAYMENT_REQUIRED_HEADER: payload });
    }
    return json({ status: 'ok', proof }, 200, { 'x-plaidly-payment': proof });
  };

  const facilitator: X402Facilitator = {
    createProof: async () => {
      calls.facilitator += 1;
      return 'facilitator-proof';
    },
  };

  const response = await retryRequestWithX402Proof(doRequest, { facilitator });

  assert.equal(response.status, 200);
  assert.equal(calls.facilitator, 1);
  assert.equal(calls.requests, 2);
  assert.equal(response.headers.get('x-plaidly-payment'), 'facilitator-proof');
});

test('resolveX402Proof uses verifier and falls back when provider verification fails', async () => {
  const badProvider: X402ProofProvider = {
    createProof: async () => 'bad-proof',
    verifyProof: async () => false,
  };
  const goodFacilitator: X402Facilitator = {
    createProof: async () => 'facilitated-proof',
    verifyProof: async () => true,
  };

  const proof = await resolveX402Proof(CHALLENGE as unknown as X402Challenge, badProvider, goodFacilitator);
  assert.equal(proof, 'facilitated-proof');
});

test('resolveX402Proof throws when no proof mechanism exists', async () => {
  await assert.rejects(
    () =>
      resolveX402Proof(CHALLENGE as unknown as X402Challenge, undefined, undefined),
    (err: unknown) => err instanceof Error && err.message === ErrX402ProofUnavailable,
  );
});

test('retryRequestWithX402Proof skips proof flow on non-402 responses', async () => {
  const calls: Array<{ proof: string; header: string }> = [];
  const doRequest: X402RequestExecutor = async (proof, header) => {
    calls.push({ proof, header });
    return json({ status: 'ok' }, 200);
  };

  const response = await retryRequestWithX402Proof(doRequest, {
    proofProvider: {
      createProof: async () => 'proof',
    },
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].proof, '');
});

test('parseX402ChallengeFromHeader rejects invalid payload', async () => {
  assert.throws(
    () => parseX402ChallengeFromHeader('not-base64-json'),
    (err: unknown) => err instanceof Error && err.message === ErrInvalidX402Challenge,
  );
});
