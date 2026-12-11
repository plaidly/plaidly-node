import * as plaidlyNode from '../../dist/index.js';

const {
  PLAIDLY_PAYMENT_HEADER,
  PlaidlyClient,
  constructWebhookEvent,
  constructWebhookEventWithSecrets,
  createPaymentSessionAndWait,
  parseX402Challenge,
  retryRequestWithX402Proof,
  waitForTerminalSession,
} = plaidlyNode;

export class PlaidlyMcpService {
  rememberedMerchant;

  constructor(config, fetchImpl = globalThis.fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    if (!this.fetchImpl) {
      throw new Error('Plaidly MCP server requires global fetch');
    }
  }

  async registerMerchant(input) {
    const merchant = await this.publicClient().merchants.register({
      idempotency_key: input.idempotency_key,
      name: input.name,
      sandbox: input.sandbox ?? true,
      webhook_url: input.webhook_url,
    });

    if (input.remember !== false) {
      this.rememberedMerchant = merchant;
    }

    return merchant;
  }

  async createSession(input) {
    const resolved = this.resolveApiKey(input.api_key);
    if (!resolved.apiKey) {
      throw new Error(
        'create_session requires api_key, PLAIDLY_API_KEY, or a remembered merchant from register_merchant',
      );
    }

    const client = this.authenticatedClient(resolved.apiKey);
    const request = {
      amount: input.amount,
      expires_in: input.expires_in,
      metadata: input.metadata,
      paymentMethod: input.paymentMethod,
    };

    const session = input.wait_for_terminal
      ? await createPaymentSessionAndWait(client, request, {
          attempts: input.poll_attempts,
          intervalMs: input.poll_interval_ms,
        })
      : await client.paymentSessions.create(request);

    return {
      apiKeySource: resolved.source,
      session,
    };
  }

  async simulatePayment(input) {
    const client = this.publicClient();
    const session = await client.paymentSessions.simulate(input.session_id);

    if (!input.wait_for_terminal) {
      return session;
    }

    return waitForTerminalSession(client, session.session_id, {
      attempts: input.poll_attempts,
      intervalMs: input.poll_interval_ms,
    });
  }

  verifyWebhook(input) {
    const resolved = this.resolveWebhookSecrets(input.secret, input.secrets);
    if (resolved.secrets.length === 0) {
      throw new Error(
        'verify_webhook requires secret, secrets, PLAIDLY_WEBHOOK_SECRET, or a remembered merchant webhook_secret',
      );
    }

    const options = {
      now: input.now_unix,
      toleranceSeconds: input.tolerance_seconds,
    };

    const event = resolved.secrets.length === 1
      ? constructWebhookEvent(
          input.payload,
          input.signature_header,
          resolved.secrets[0],
          options,
        )
      : constructWebhookEventWithSecrets(
          input.payload,
          input.signature_header,
          resolved.secrets,
          options,
        );

    return {
      event,
      secretCount: resolved.secrets.length,
      secretSource: resolved.source,
    };
  }

  async payX402Resource(input) {
    const paymentHeader = input.payment_header ?? PLAIDLY_PAYMENT_HEADER;
    const proofSource = this.resolveProofSource(input.proof);
    const proof = input.proof ?? this.config.x402Proof;
    let firstChallenge;

    const doRequest = async (proofValue, headerName) => {
      const headers = new Headers(input.headers ?? {});
      if (!headers.has('accept')) {
        headers.set('accept', 'application/json, text/plain;q=0.9, */*;q=0.8');
      }
      if (input.body && !headers.has('content-type') && looksLikeJson(input.body)) {
        headers.set('content-type', 'application/json');
      }
      if (proofValue) {
        headers.set(headerName, proofValue);
      }

      return this.fetchImpl(input.url, {
        body: canHaveBody(input.method) ? input.body : undefined,
        headers,
        method: input.method,
      });
    };

    if (proof) {
      const response = await retryRequestWithX402Proof(
        async (proofValue, headerName) => {
          const current = await doRequest(proofValue, headerName);
          if (current.status === 402 && !firstChallenge) {
            firstChallenge = await this.tryParseChallenge(current.clone());
          }
          return current;
        },
        {
          paymentHeader,
          proofProvider: {
            createProof: async () => proof,
            verifyProof: async (_challenge, candidate) => candidate.length > 0,
          },
        },
      );

      if (response.status === 402 && !firstChallenge) {
        firstChallenge = await this.tryParseChallenge(response.clone());
      }

      return {
        body: await response.text(),
        headers: headersToObject(response.headers),
        paymentHeader,
        paymentRequired: firstChallenge !== undefined,
        proofSource,
        status: response.status,
        x402Challenge: firstChallenge,
      };
    }

    const response = await doRequest('', paymentHeader);
    const challenge = response.status === 402
      ? await this.tryParseChallenge(response.clone())
      : undefined;

    return {
      body: await response.text(),
      headers: headersToObject(response.headers),
      paymentHeader,
      paymentRequired: response.status === 402,
      proofSource,
      status: response.status,
      x402Challenge: challenge,
    };
  }

  authenticatedClient(apiKey) {
    return new PlaidlyClient({
      apiKey,
      baseUrl: this.config.baseUrl,
      fetch: this.fetchImpl,
      maxRetries: this.config.maxRetries,
      timeout: this.config.timeout,
    });
  }

  publicClient() {
    return new PlaidlyClient({
      baseUrl: this.config.baseUrl,
      fetch: this.fetchImpl,
      maxRetries: this.config.maxRetries,
      timeout: this.config.timeout,
    });
  }

  resolveApiKey(apiKey) {
    if (apiKey) {
      return { apiKey, source: 'input' };
    }
    if (this.rememberedMerchant?.api_key) {
      return { apiKey: this.rememberedMerchant.api_key, source: 'remembered' };
    }
    if (this.config.apiKey) {
      return { apiKey: this.config.apiKey, source: 'env' };
    }
    return { source: 'none' };
  }

  resolveProofSource(proof) {
    if (proof) {
      return 'input';
    }
    if (this.config.x402Proof) {
      return 'env';
    }
    return 'none';
  }

  resolveWebhookSecrets(secret, secrets) {
    const fromInput = [
      secret,
      ...(secrets ?? []),
    ].filter((value) => Boolean(value && value.length > 0));

    if (fromInput.length > 0) {
      return {
        secrets: uniqueValues(fromInput),
        source: secrets && secrets.length > 0 ? 'inputs' : 'input',
      };
    }
    if (this.rememberedMerchant?.webhook_secret) {
      return {
        secrets: [this.rememberedMerchant.webhook_secret],
        source: 'remembered',
      };
    }
    if (this.config.webhookSecret) {
      return {
        secrets: [this.config.webhookSecret],
        source: 'env',
      };
    }
    return { secrets: [], source: 'none' };
  }

  async tryParseChallenge(response) {
    try {
      return await parseX402Challenge(response);
    } catch {
      return undefined;
    }
  }
}

function canHaveBody(method) {
  return method !== 'DELETE' && method !== 'GET';
}

export function describePlaidlyError(error) {
  if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error) {
    return {
      code: String(error.code),
      message: error.message,
    };
  }

  if (error instanceof Error) {
    return {
      code: error.name || 'ERROR',
      message: error.message,
    };
  }

  return {
    code: 'ERROR',
    message: 'Unknown error',
  };
}

function headersToObject(headers) {
  const result = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function looksLikeJson(value) {
  const trimmed = value.trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function uniqueValues(values) {
  return [...new Set(values)];
}
