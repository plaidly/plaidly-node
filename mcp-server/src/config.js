const DEFAULT_BASE_URL = 'https://api.plaidly.io';
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 30_000;

function parsePositiveInteger(rawValue, fallback, name) {
  if (!rawValue) {
    return fallback;
  }

  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

export function loadConfig(env = process.env) {
  return {
    apiKey: env.PLAIDLY_API_KEY,
    baseUrl: (env.PLAIDLY_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, ''),
    maxRetries: parsePositiveInteger(
      env.PLAIDLY_MAX_RETRIES,
      DEFAULT_MAX_RETRIES,
      'PLAIDLY_MAX_RETRIES',
    ),
    timeout: parsePositiveInteger(
      env.PLAIDLY_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      'PLAIDLY_TIMEOUT_MS',
    ),
    webhookSecret: env.PLAIDLY_WEBHOOK_SECRET,
    x402Proof: env.PLAIDLY_X402_PROOF,
  };
}
