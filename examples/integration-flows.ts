import {
  PlaidlyClient,
  constructWebhookEventWithSecrets,
  onboardSandboxWithSimulation,
  retryRequestWithX402Proof,
  type X402ProofProvider,
} from '@plaidly/node';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * Sandbox merchant onboarding flow.
 *
 * The merchant registration step is the production-side setup, and the sandbox
 * helper then creates, simulates, polls, and optionally fetches the receipt for
 * a demo payment session.
 */
export async function sandboxMerchantSessionFlow(): Promise<void> {
  const publicClient = new PlaidlyClient();
  const merchant = await publicClient.merchants.register({
    name: 'Acme Demo Store',
    webhook_url: requireEnv('PLAIDLY_WEBHOOK_URL'),
  });

  const merchantClient = new PlaidlyClient({ apiKey: merchant.api_key });
  const { demoSession, terminalSession, receipt } = await onboardSandboxWithSimulation(
    merchantClient,
    {
      chain: 'solana',
      token: 'USDC',
      network: 'testnet',
    },
    {
      simulate: true,
      includeReceipt: true,
      attempts: 30,
      intervalMs: 1_000,
    },
  );

  console.log({
    merchantId: merchant.id,
    merchantWebhook: merchant.webhook_url,
    demoSessionId: demoSession.session_id,
    terminalStatus: terminalSession.status,
    receiptBytes: receipt?.size ?? 0,
  });
}

/**
 * Webhook verification during secret rotation.
 *
 * Call this from an express.raw route or another handler that preserves the raw
 * request body. Pass the current secret first, then the previous secret for the
 * overlap window while both keys are accepted.
 */
export function verifyWebhookDuringRotation(
  rawBody: string | Buffer,
  signatureHeader: string,
): void {
  const secrets = [
    requireEnv('PLAIDLY_WEBHOOK_SECRET_CURRENT'),
    requireEnv('PLAIDLY_WEBHOOK_SECRET_PREVIOUS'),
  ];

  const event = constructWebhookEventWithSecrets(rawBody, signatureHeader, secrets, {
    toleranceSeconds: 300,
  });

  console.log({
    eventType: event.event_type,
    sessionId: event.session_id,
    status: event.status,
  });
}

/**
 * x402 retry flow for a paid resource.
 *
 * The helper performs the initial unauthenticated request, parses the 402
 * challenge, creates a proof, and retries with the payment header the endpoint
 * expects.
 */
export async function fetchPaidResourceWithX402Retry(resourceUrl: string): Promise<string> {
  const proofProvider: X402ProofProvider = {
    createProof: async (challenge) => {
      const resource = challenge.resource ?? resourceUrl;
      const amount = challenge.amount ?? challenge.maxAmountRequired ?? '0';
      return `signed-proof:${resource}:${amount}`;
    },
    verifyProof: async (challenge, proof) =>
      proof.startsWith('signed-proof:') && proof.includes(challenge.resource ?? resourceUrl),
  };

  const response = await retryRequestWithX402Proof(
    async (proof, paymentHeader) => {
      const headers = new Headers({
        Accept: 'application/json',
      });

      if (proof) {
        headers.set(paymentHeader, proof);
      }

      return fetch(resourceUrl, { headers });
    },
    {
      proofProvider,
    },
  );

  return response.text();
}
